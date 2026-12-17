//! One private connector per desktop instance. The pipe owns the lifetime of
//! the session, even if the webview disappears before it can send pagehide.
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

const OFFLINE: &str = "unavailable";
type Replies = Arc<Mutex<BTreeMap<String, oneshot::Sender<Value>>>>;
type Headers = BTreeMap<String, String>;

struct Worker {
    child: Child,
    writer: Option<mpsc::SyncSender<Vec<u8>>>,
    replies: Replies,
}

impl Worker {
    fn spawn(dir: &Path, offline: bool) -> Result<Self, &'static str> {
        let program = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
        let script = dir.join("terminal.mjs");
        if !dir.is_absolute() || !script.is_file() {
            return Err(OFFLINE);
        }
        let mut cmd = Command::new(program);
        cmd.arg(script)
            .current_dir(dir)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if offline {
            cmd.env("PRISMATIK_OFFLINE", "1");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.spawn().map_err(|_| OFFLINE)?;
        let mut input = child.stdin.take().ok_or(OFFLINE)?;
        let mut output = BufReader::new(child.stdout.take().ok_or(OFFLINE)?);
        let replies = Replies::default();
        let inbox = Arc::clone(&replies);
        let (writer, lines) = mpsc::sync_channel::<Vec<u8>>(128);
        // Never block the main window or a shutdown lock on a pipe write.
        thread::spawn(move || {
            for line in lines {
                if input.write_all(&line).is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            let mut line = Vec::new();
            loop {
                line.clear();
                if output
                    .by_ref()
                    // At most 52 MiB for paper history before JSON string escaping.
                    .take(112 * 1024 * 1024)
                    .read_until(b'\n', &mut line)
                    .is_err()
                    || !line.ends_with(b"\n")
                {
                    break;
                }
                let Ok(record) = serde_json::from_slice::<Value>(&line) else {
                    break;
                };
                let Some(id) = record["id"].as_str() else {
                    break;
                };
                if let Some(sender) = inbox.lock().ok().and_then(|mut map| map.remove(id)) {
                    let _ = sender.send(record);
                }
            }
            if let Ok(mut map) = inbox.lock() {
                map.clear();
            }
        });
        Ok(Self {
            child,
            writer: Some(writer),
            replies,
        })
    }

    fn send(&self, record: Value) -> Result<(), &'static str> {
        let mut line = serde_json::to_vec(&record).map_err(|_| OFFLINE)?;
        if line.len() > 32768 {
            return Err("denied");
        }
        line.push(b'\n');
        self.writer
            .as_ref()
            .ok_or(OFFLINE)?
            .try_send(line)
            .map_err(|_| OFFLINE)
    }

    fn request(
        &self,
        id: &str,
        path: &str,
        headers: Headers,
    ) -> Result<oneshot::Receiver<Value>, &'static str> {
        let (tx, rx) = oneshot::channel();
        let mut map = self.replies.lock().map_err(|_| OFFLINE)?;
        if map.len() >= 64 || map.contains_key(id) {
            return Err("busy");
        }
        self.send(json!({"id":id, "path":path, "headers":headers}))?;
        map.insert(id.into(), tx);
        Ok(rx)
    }

    fn cancel(&self, id: &str) {
        if self
            .replies
            .lock()
            .ok()
            .and_then(|mut map| map.remove(id))
            .is_some()
        {
            let _ = self.send(json!({"cancel":id}));
        }
    }

    fn shutdown(&mut self) {
        if self.writer.take().is_none() {
            return;
        }
        if let Ok(mut map) = self.replies.lock() {
            map.clear();
        }
        // Closing stdin lets the host abort outstanding work, release login
        // listeners and reap its connectors. Only kill our own wedged child.
        for _ in 0..150 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[derive(Default)]
struct Runtime {
    dir: Option<PathBuf>,
    worker: Option<Worker>,
}
impl Runtime {
    fn connect(&mut self) -> Result<&Worker, &'static str> {
        let dir = self.dir.as_deref().ok_or(OFFLINE)?;
        if !self
            .worker
            .as_mut()
            .is_some_and(|w| matches!(w.child.try_wait(), Ok(None)))
        {
            // Reconnect on a new request only. An interrupted approval might
            // already have reached the paper ledger and must never be replayed.
            self.worker = Some(Worker::spawn(dir, false)?);
        }
        self.worker.as_ref().ok_or(OFFLINE)
    }
}
#[derive(Default)]
pub struct Terminal(Mutex<Runtime>);

pub fn start(handle: &AppHandle) {
    let terminal = handle.state::<Terminal>();
    if let Ok(mut runtime) = terminal.0.lock() {
        runtime.dir = handle
            .path()
            .resource_dir()
            .ok()
            .map(|dir| dir.join("terminal"));
        let _ = runtime.connect();
    };
}

pub fn stop(handle: &AppHandle) {
    let terminal = handle.state::<Terminal>();
    if let Ok(mut runtime) = terminal.0.lock() {
        runtime.dir = None;
        drop(runtime.worker.take());
    };
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn cancel(terminal: &Terminal, id: &str) {
    if let Ok(runtime) = terminal.0.lock() {
        if let Some(worker) = &runtime.worker {
            worker.cancel(id);
        }
    }
}

#[tauri::command]
pub async fn terminal_request(
    state: State<'_, Terminal>,
    id: String,
    path: String,
    headers: Headers,
) -> Result<Value, &'static str> {
    if !valid_id(&id)
        || !path.starts_with("/__")
        || path.len() > 320
        || headers.len() > 24
        || headers.iter().any(|(k, v)| {
            !k.starts_with("x-prismatik-")
                || k.len() > 40
                || v.len() > 8192
                || !v.bytes().all(|b| (32..=126).contains(&b))
        })
    {
        return Err("denied");
    }
    let receiver = state
        .0
        .lock()
        .map_err(|_| OFFLINE)?
        .connect()?
        .request(&id, &path, headers)?;
    match tokio::time::timeout(Duration::from_secs(100), receiver).await {
        Ok(Ok(reply)) => Ok(reply),
        _ => {
            cancel(&state, &id);
            Err(OFFLINE)
        },
    }
}

#[tauri::command]
pub fn terminal_cancel(state: State<'_, Terminal>, id: String) {
    if valid_id(&id) {
        cancel(&state, &id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipc_id_is_an_opaque_capability() {
        assert!(valid_id(&"a1".repeat(16)));
        assert!(!valid_id(&"a".repeat(31)));
        assert!(!valid_id(&"Z".repeat(32)));
    }

    #[tokio::test]
    #[ignore = "stage with node scripts/build-terminal.mjs --debug first"]
    async fn desktop_relaunch() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/terminal");
        for _ in 0..2 {
            let mut worker = Worker::spawn(&dir, true).expect("staged connector");
            let headers = Headers::from([
                ("x-prismatik-desk".into(), "1".into()),
                ("x-prismatik-tab".into(), "4".repeat(64)),
                ("x-prismatik-sequence".into(), "1".into()),
                ("x-prismatik-visibility".into(), "visible".into()),
            ]);
            let open = worker
                .request(&"1".repeat(32), "/__session/open", headers.clone())
                .unwrap();
            let offline = worker
                .request(&"2".repeat(32), "/__market/crypto/BTC/5", headers.clone())
                .unwrap();
            let blocked = worker
                .request(&"3".repeat(32), "/__market/../foo", headers.clone())
                .unwrap();
            let cancelled = worker
                .request(&"4".repeat(32), "/__context/status", headers)
                .unwrap();
            worker.cancel(&"4".repeat(32));
            tokio::time::timeout(Duration::from_secs(10), async {
                assert_eq!(open.await.unwrap()["status"], 204);
                assert!(offline.await.unwrap()["body"]
                    .as_str()
                    .unwrap()
                    .contains("offline"));
                assert_eq!(blocked.await.unwrap()["status"], 403);
                assert!(cancelled.await.is_err());
            })
            .await
            .unwrap();
            // Intentionally omit pagehide. Exit itself owns session cleanup.
            worker.shutdown();
            assert!(worker.child.try_wait().unwrap().unwrap().success());
        }
    }
}
