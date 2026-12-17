//! Derived, numeric GDELT observations only. The ordinary metadata-only
//! policy cannot opt a probe into this archive. A separate time-limited
//! aggregate grant is required in addition to the exact ingestion policy.
use super::{
    endpoints::{gdelt_base, HistoryBin, MAX_BIN_AGE_MS},
    local_path, Failure,
};
use prismatik_determinism::Clock;
use prismatik_determinism::{ContentHash, SystemClock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

const INTERVAL: i64 = 900_000;
const DAY: i64 = 86_400_000;
const LIMIT: usize = 512;
const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Grant {
    version: u8,
    valid_from: i64,
    valid_until: i64,
    sources: Vec<String>,
    retention: String,
    redistribution: String,
}
impl Grant {
    fn allows(&self, id: &str, observed: i64, now: i64) -> bool {
        self.version == 1
            && self.retention == "aggregates_only"
            && self.redistribution == "prohibited"
            && self.valid_from > 0
            && self.valid_from <= observed
            && observed <= now
            && now < self.valid_until
            && self.valid_until - self.valid_from <= DAY
            && self.sources.len() <= 16
            && self.sources.iter().all(|s| gdelt_base(s).is_some())
            && self.sources.iter().any(|s| s == id)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Batch {
    id: String,
    observed_at: i64,
    hash: String,
    bins: Vec<HistoryBin>,
}
impl Batch {
    fn valid(&self, now: i64) -> bool {
        if gdelt_base(&self.id).is_none()
            || !digest_str(&self.hash)
            || self.observed_at > now
            || self.observed_at <= 0
            || self.bins.is_empty()
            || self.bins.len() > 96
        {
            return false;
        }
        let mut prev = 0;
        let tone = self.id.ends_with("-tone");
        for b in &self.bins {
            if b.at <= prev
                || b.at % INTERVAL != 0
                || b.at > self.observed_at - INTERVAL
                || self.observed_at - b.at > MAX_BIN_AGE_MS
                || !b.value.is_finite()
            {
                return false;
            }
            match (tone, b.total) {
                (true, None) if (-100.0..=100.0).contains(&b.value) => {},
                (false, Some(n))
                    if n > 0
                        && n <= 9_007_199_254_740_991
                        && b.value.fract() == 0.0
                        && (0.0..=n as f64).contains(&b.value) => {},
                _ => return false,
            }
            prev = b.at;
        }
        true
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    version: u8,
    index: usize,
    previous: String,
    batch: Batch,
}
fn digest_str(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|x| x.is_ascii_digit() || (b'a'..=b'f').contains(&x))
}
fn digest(data: &[u8]) -> String {
    hex::encode(ContentHash::from_bytes(data).as_bytes())
}
fn merkle(leaves: &[String]) -> String {
    if leaves.is_empty() {
        return GENESIS.into();
    }
    let mut layer: Vec<_> = leaves
        .iter()
        .map(|h| digest(format!("leaf:{h}").as_bytes()))
        .collect();
    while layer.len() > 1 {
        layer = layer
            .chunks(2)
            .map(|p| match p {
                [a, b] => digest(format!("node:{a}{b}").as_bytes()),
                _ => p[0].clone(),
            })
            .collect();
    }
    layer.pop().unwrap_or_default()
}
fn regular(p: &Path, dir: bool) -> bool {
    let Ok(meta) = fs::symlink_metadata(p) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if dir {
        meta.is_dir()
    } else {
        meta.is_file() && meta.len() <= 32_768
    }
}

struct Archive {
    digests: Vec<String>,
    recent: Vec<Batch>,
}
impl Archive {
    fn head(&self) -> &str {
        self.digests.last().map_or(GENESIS, String::as_str)
    }
    fn open(path: &Path, now: i64) -> Result<Self, Failure> {
        if !regular(path, true) {
            return Err(Failure::Unavailable);
        }
        let mut names = Vec::new();
        for item in fs::read_dir(path).map_err(|_| Failure::Unavailable)? {
            let p = item.map_err(|_| Failure::Unavailable)?.path();
            if p.extension().is_some_and(|s| s == "json") {
                if !regular(&p, false) || names.len() >= 100_000 {
                    return Err(Failure::Data);
                }
                names.push(p);
            }
        }
        names.sort();
        let mut chain = Self {
            digests: Vec::with_capacity(names.len()),
            recent: Vec::new(),
        };
        let mut last = 0;
        for (i, p) in names.iter().enumerate() {
            let bytes = fs::read(p).map_err(|_| Failure::Unavailable)?;
            // Hash the exact written bytes. Parsing and re-serializing a tone
            // float could change its final decimal on some platforms.
            let prefix_len = b"{\"digest\":\"".len() + 64 + b"\",\"entry\":".len();
            let body = bytes
                .get(prefix_len..bytes.len().saturating_sub(1))
                .ok_or(Failure::Data)?;
            let e: Entry = serde_json::from_slice(body).map_err(|_| Failure::Data)?;
            let hash = digest(body);
            if !bytes.starts_with(format!("{{\"digest\":\"{hash}\",\"entry\":").as_bytes())
                || !bytes.ends_with(b"}")
                || p.file_name().and_then(|n| n.to_str()) != Some(&format!("{i:010}.json"))
                || e.version != 1
                || e.index != i
                || e.previous != chain.head()
                || e.batch.observed_at <= last
                || !e.batch.valid(now)
            {
                return Err(Failure::Data);
            }
            last = e.batch.observed_at;
            chain.digests.push(hash);
            if i + LIMIT >= names.len() {
                chain.recent.push(e.batch);
            }
        }
        Ok(chain)
    }
    fn summary(&self) -> Value {
        json!({"records":self.recent,"count":self.digests.len(),"head":self.head(),"root":merkle(&self.digests)})
    }
}

fn append(dir: &Path, batch: Batch, now: i64) -> Result<(), Failure> {
    if !batch.valid(now) {
        return Err(Failure::Data);
    }
    let chain = Archive::open(dir, now)?;
    let index = chain.digests.len();
    if let Some(last) = chain.recent.last() {
        if batch.observed_at <= last.observed_at {
            if last.observed_at == batch.observed_at
                && last.id == batch.id
                && last.hash == batch.hash
                && last.bins == batch.bins
            {
                return Ok(());
            }
            return Err(Failure::Data);
        }
    }
    // A single publisher owns each slot. Leave interrupted staging files
    // uncommitted. A successful hard link never replaces a previous record.
    let body = serde_json::to_vec(&Entry {
        version: 1,
        index,
        previous: chain.head().into(),
        batch,
    })
    .map_err(|_| Failure::Data)?;
    let hash = digest(&body);
    let slot = dir.join(format!("{index:010}-{}-{hash}.stage", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&slot)
        .map_err(|_| Failure::Unavailable)?;
    let result = (|| {
        write!(file, "{{\"digest\":\"{hash}\",\"entry\":")
            .and_then(|_| file.write_all(&body))
            .and_then(|_| file.write_all(b"}"))
            .and_then(|_| file.sync_all())
            .map_err(|_| Failure::Unavailable)?;
        drop(file);
        fs::hard_link(&slot, dir.join(format!("{index:010}.json")))
            .map_err(|_| Failure::Unavailable)?;
        Ok(())
    })();
    let _ = fs::remove_file(slot);
    result
}
fn clock() -> i64 {
    (SystemClock::new().now().unix_timestamp_nanos() / 1_000_000) as i64
}
pub(super) fn record(
    id: &str,
    observed_at: i64,
    hash: &str,
    bins: Vec<HistoryBin>,
) -> Result<(), Failure> {
    if std::env::var_os("PRISMATIK_NEWS_GRANT").is_none() {
        return Ok(());
    }
    let path = local_path("PRISMATIK_NEWS_GRANT").ok_or(Failure::Policy)?;
    if !regular(&path, false) {
        return Err(Failure::Policy);
    }
    let grant: Grant = serde_json::from_slice(&fs::read(path).map_err(|_| Failure::Policy)?)
        .map_err(|_| Failure::Policy)?;
    let now = clock();
    if !grant.allows(id, observed_at, now) {
        return Err(Failure::Policy);
    }
    let dir = local_path("PRISMATIK_NEWS_STORE").ok_or(Failure::Policy)?;
    append(
        &dir,
        Batch {
            id: id.into(),
            observed_at,
            hash: hash.into(),
            bins,
        },
        now,
    )
}

pub(super) fn read() -> Result<Value, Failure> {
    let dir = local_path("PRISMATIK_NEWS_STORE").ok_or(Failure::Policy)?;
    if matches!(dir.try_exists(), Ok(false)) {
        return Ok(Archive {
            digests: vec![],
            recent: vec![],
        }
        .summary());
    }
    Ok(Archive::open(&dir, clock())?.summary())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn batch(n: i64) -> Batch {
        Batch {
            id: "gdelt".into(),
            observed_at: DAY + n,
            hash: digest(b"provider"),
            bins: vec![HistoryBin {
                at: DAY - INTERVAL,
                value: 3.0,
                total: Some(404),
            }],
        }
    }
    #[test]
    fn chain_preserves_revisions_and_rejects_tampering() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path();
        append(path, batch(1), DAY + 2).unwrap();
        append(path, batch(1), DAY + 2).unwrap();
        let initial = Archive::open(path, DAY + 2).unwrap().summary();
        assert_eq!(initial["count"], 1);
        let mut revised = batch(2);
        revised.bins[0].value = 9.0;
        append(path, revised, DAY + 2).unwrap();
        let result = Archive::open(path, DAY + 2).unwrap().summary();
        assert_eq!(result["count"], 2);
        assert_ne!(result["root"], initial["root"]);
        assert_eq!(result["records"][0], initial["records"][0]);
        assert!(append(path, batch(1), DAY + 2).is_err());
        let file = path.join("0000000000.json");
        let text = fs::read_to_string(&file).unwrap();
        fs::write(file, text.replace("404", "405")).unwrap();
        assert!(Archive::open(path, DAY + 2).is_err());
        assert!(append(path, batch(3), DAY + 3).is_err());
    }
    #[test]
    fn tone_and_counts_are_distinct_and_incomplete_bins_cannot_enter() {
        let mut b = batch(0);
        assert!(b.valid(DAY));
        b.id = "gdelt-us-stocks-tone".into();
        assert!(!b.valid(DAY));
        b.bins[0].total = None;
        b.bins[0].value = -0.123456789012345;
        assert!(b.valid(DAY));
        let tmp = tempfile::tempdir().unwrap();
        append(tmp.path(), b, DAY).unwrap();
        assert_eq!(Archive::open(tmp.path(), DAY).unwrap().recent.len(), 1);
        let mut b = batch(1);
        b.bins[0].at = DAY;
        assert!(!b.valid(DAY + 1));
        let mut b = batch(1);
        b.bins.push(b.bins[0].clone());
        assert!(!b.valid(DAY + 1));
        assert!(!batch(1).valid(DAY));
    }
    #[test]
    fn no_implicit_rights_from_generic_metadata_policy() {
        let mut g = Grant {
            version: 1,
            valid_from: 1,
            valid_until: 1 + DAY,
            sources: vec!["gdelt".into()],
            retention: "metadata_only".into(),
            redistribution: "prohibited".into(),
        };
        assert!(!g.allows("gdelt", 2, 2));
        g.retention = "aggregates_only".into();
        assert!(g.allows("gdelt", 2, 2));
        assert!(!g.allows("gdelt-tone", 2, 2));
        assert!(!g.allows("gdelt", 0, 2));
        assert!(!g.allows("gdelt", 2, 1 + DAY));
        g.valid_until += 1;
        assert!(!g.allows("gdelt", 2, 2));
    }
}
