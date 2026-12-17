import { tabNonce } from "./localTab.ts";
import { terminalFetch } from "./terminalFetch.ts";

// Keep order across workspace remounts and back/forward cache restoration.
// A fresh browser reload also creates a new in-memory tab capability.
let sequence = 0;
export function terminalSession() {
  const tab = tabNonce();
  let open = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: AbortController | undefined;
  function post(action: "open" | "pulse" | "close") {
    pending?.abort();
    pending = action === "close" ? undefined : new AbortController();
    const timeout = AbortSignal.timeout(10_000);
    void terminalFetch("/__session/" + action, {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
      keepalive: action === "close" || document.hidden,
      signal: pending ? AbortSignal.any([pending.signal, timeout]) : timeout,
      headers: {
        "X-Prismatik-Desk": "1", "X-Prismatik-Tab": tab,
        "X-Prismatik-Visibility": document.hidden ? "hidden" : "visible",
        "X-Prismatik-Sequence": String(++sequence),
      },
    }).catch(() => { /* A disconnected page is covered by the server timeout. */ });
  }
  function pulse() { if (open) post("pulse"); }
  function start() {
    if (open) return;
    open = true;
    post("open");
    timer = setInterval(pulse, 25_000);
  }
  function stop() {
    if (!open) return;
    open = false;
    clearInterval(timer);
    post("close");
  }
  window.addEventListener("pageshow", start);
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", pulse);
  start();
  return () => {
    window.removeEventListener("pageshow", start);
    window.removeEventListener("pagehide", stop);
    document.removeEventListener("visibilitychange", pulse);
    stop();
  };
}
