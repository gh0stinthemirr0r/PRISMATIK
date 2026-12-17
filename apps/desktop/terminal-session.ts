import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";

const nonce = /^[a-f0-9]{64}$/;
const visibleTimeout = 120_000;
const hiddenTimeout = 30 * 60_000;
type Close = (tab: string, last: boolean) => void;
type Event = "open" | "pulse" | "close";
type Presence = { expires: number; hidden: boolean; sequence: number; controller: AbortController };

// One local terminal server owns a bounded set of browser tabs. Keep only
// timing, cancellation and ordering state. No credentials, URLs or feed data.
export function createSessions(clock = () => performance.now()) {
  const active = new Map<string, Presence>();
  const retired = new Map<string, { expires: number; sequence: number }>();
  const listeners = new Set<Close>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function retire(tab: string, sequence: number) {
    const row = active.get(tab);
    active.delete(tab);
    // An old keepalive close must not tear down a later pageshow. Likewise
    // a delayed pulse or provider request cannot resurrect a closed tab.
    retired.delete(tab);
    if (retired.size >= 256) retired.delete(retired.keys().next().value!);
    retired.set(tab, { sequence, expires: clock() + visibleTimeout });
    if (!row) return;
    row.controller.abort();
    const last = !active.size;
    for (const listener of listeners) {
      try { listener(tab, last); } catch { /* Continue closing other independent connectors. */ }
    }
  }
  function expire() {
    const now = clock();
    for (const [key, row] of retired) if (row.expires <= now) retired.delete(key);
    for (const [key, row] of active) if (row.expires <= now) retire(key, row.sequence);
  }
  function schedule() {
    clearTimeout(timer);
    let next = Infinity;
    for (const row of active.values()) next = Math.min(next, row.expires);
    for (const row of retired.values()) next = Math.min(next, row.expires);
    if (Number.isFinite(next)) {
      timer = setTimeout(() => { expire(); schedule(); }, Math.max(1, Math.ceil(next - clock())));
      timer.unref?.();
    }
  }
  function register(tab: string, action?: Event, sequence = 0, hidden = false): AbortSignal | undefined {
    if (typeof tab !== "string" || !nonce.test(tab)) return;
    expire();
    const row = active.get(tab);
    const last = retired.get(tab);
    if (action) {
      if (!Number.isSafeInteger(sequence) || sequence <= (row?.sequence ?? last?.sequence ?? 0)) return;
      if (action === "close") { retire(tab, sequence); schedule(); return; }
    } else if (last) return;
    if (!row && active.size >= 128) return;
    const current = row ?? { controller: new AbortController(), sequence: 0, hidden: false, expires: 0 };
    if (action) {
      current.sequence = sequence;
      current.hidden = hidden;
    }
    current.expires = clock() + (current.hidden ? hiddenTimeout : visibleTimeout);
    retired.delete(tab);
    active.set(tab, current);
    schedule();
    return current.controller.signal;
  }
  return {
    touch: (tab: string) => register(tab),
    event: (tab: string, action: Event, sequence: number, hidden: boolean) => register(tab, action, sequence, hidden),
    onClose(callback: Close) {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    shutdown() {
      for (const [key, row] of active) retire(key, row.sequence);
      retired.clear();
      clearTimeout(timer);
    },
  };
}

export const sessions = createSessions();
export function sessionHandler(registry = sessions): Connect.NextHandleFunction {
  return (req, res, next) => {
    if (!req.url?.startsWith("/__session/")) return next();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const host = "127.0.0.1:" + req.socket.localPort;
    const action = req.url.slice("/__session/".length);
    const tab = req.headers["x-prismatik-tab"];
    const order = req.headers["x-prismatik-sequence"];
    const visibility = req.headers["x-prismatik-visibility"];
    if ((action !== "open" && action !== "pulse" && action !== "close") ||
        req.method !== "POST" || req.socket.remoteAddress !== "127.0.0.1" ||
        req.headers.host !== host || req.headers.origin !== "http://" + host ||
        req.headers["x-prismatik-desk"] !== "1" || typeof tab !== "string" || !nonce.test(tab) ||
        typeof order !== "string" || !/^[1-9]\d{0,14}$/.test(order) ||
        (visibility !== "visible" && visibility !== "hidden") ||
        req.headers["transfer-encoding"] !== undefined || (req.headers["content-length"] ?? "0") !== "0") {
      res.statusCode = 403;
    } else {
      registry.event(tab, action, Number(order), visibility === "hidden");
      res.statusCode = 204;
    }
    res.end();
  };
}

export function terminalSessionBridge(): Plugin {
  function install(server: ViteDevServer | PreviewServer) {
    server.middlewares.use(sessionHandler());
    server.httpServer?.once("close", sessions.shutdown);
  }
  return { name: "prismatik-terminal-session", configureServer: install, configurePreviewServer: install };
}
