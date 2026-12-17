// The desktop app owns both ends of a private stdio channel. Reuse the
// development server's bounded terminal handlers without listening on a port.
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import type { Connect, ViteDevServer } from "vite";
import { terminalPlugins } from "./terminal-plugins.ts";
import { allowed, knownPath } from "./src/lib/terminalRoutes.ts";

const lifecycle = new EventEmitter();
const endpoints: Connect.NextHandleFunction[] = [];
const host = {
  httpServer: lifecycle,
  middlewares: { use: (handler: Connect.NextHandleFunction) => endpoints.push(handler) },
} as unknown as ViteDevServer;
for (const plugin of terminalPlugins()) {
  const install = plugin.configureServer;
  if (typeof install !== "function") throw new Error("Invalid terminal middleware");
  await (install as (server: ViteDevServer) => unknown)(host);
}

const pending = new Map<string, () => void>();
let stopping = false;
function reply(id: string, status: number, body: string) {
  if (!stopping) process.stdout.write(JSON.stringify({ id, status, body }) + "\n");
}
function dispatch(line: string) {
  if (stopping || line.length > 32768) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (typeof msg?.cancel === "string") return pending.get(msg.cancel)?.();
  const { id, path, headers } = msg ?? {};
  if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || pending.has(id)) return;
  if (!knownPath(path) || !headers || typeof headers !== "object" || Array.isArray(headers) ||
      Object.entries(headers).some(([key, value]) => !allowed.has(key) ||
        typeof value !== "string" || value.length > 8192 || /[^ -~]/.test(value))) {
    return reply(id, 403, '{"error":"denied"}');
  }
  if (pending.size >= 64) return reply(id, 503, '{"error":"busy"}');

  // Only bodyless requests from the main-window command enter this adapter.
  // Request origin, length, and method cannot be set through the webview.
  const loopback = "127.0.0.1";
  const authority = loopback + ":1420";
  const request = {
    method: "POST", url: path, socket: { remoteAddress: loopback, localPort: 1420 },
    headers: { ...headers, host: authority, origin: "http://" + authority },
  } as Parameters<Connect.NextHandleFunction>[0];
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200, destroyed: false, setHeader() {},
    end(body = "") {
      if (this.destroyed) return;
      reply(id, this.statusCode, body);
      close();
    },
  });
  function close() {
    if (!pending.delete(id)) return;
    response.destroyed = true;
    response.emit("close");
  }
  pending.set(id, close);
  let index = 0;
  async function next(error?: unknown): Promise<void> {
    if (response.destroyed) return;
    const handler = endpoints[index++];
    try {
      if (error || !handler) throw Error();
      await handler(request, response as unknown as Parameters<typeof handler>[1], next);
    } catch {
      response.statusCode = 503;
      response.end('{"error":"unavailable"}');
    }
  }
  void next();
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const close of pending.values()) close();
  lifecycle.emit("close");
  process.stdin.destroy();
}
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", dispatch);
input.once("close", shutdown);
process.stdin.on("error", shutdown);
process.stdout.on("error", shutdown);
process.once("SIGTERM", shutdown);

