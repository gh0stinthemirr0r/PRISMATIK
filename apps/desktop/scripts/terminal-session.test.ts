import assert from "node:assert/strict";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { Connect } from "vite";
import { contextBridge } from "../context-bridge.ts";
import { createSessions, sessionHandler, sessions } from "../terminal-session.ts";
import { contextPreferences } from "../src/lib/contextPreferences.ts";
import { contextProviders } from "../src/lib/context.ts";
import { readiness } from "../src/lib/feedPolicy.ts";
import { terminalSession } from "../src/lib/terminalSession.ts";

const a = "ab".repeat(32), b = "cd".repeat(32), c = "ed".repeat(32);
const host = "127.0.0.1:1420";

test("ordering survives late pagehide, duplicate close and same-document restore", () => {
  const registry = createSessions();
  const ended: Array<[string, boolean]> = [];
  registry.onClose(() => { throw Error("unrelated connector"); });
  const remove = registry.onClose((key, last) => ended.push([key, last]));
  assert.equal(registry.touch("bad"), undefined);
  const first = registry.touch(a)!;
  const second = registry.touch(b)!;
  assert.equal(first, registry.event(a, "open", 1, false));
  registry.event(a, "close", 3, true);
  assert.equal(first.aborted, true);
  assert.equal(second.aborted, false);
  assert.equal(registry.touch(a), undefined);
  assert.equal(registry.event(a, "pulse", 2, false), undefined);
  registry.event(a, "close", 3, true);
  const restored = registry.event(a, "open", 4, false)!;
  registry.event(a, "close", 3, true);
  assert.equal(restored.aborted, false);
  registry.event(b, "close", 1, false);
  registry.shutdown();
  assert.ok(restored.aborted && second.aborted);
  assert.deepEqual(ended, [[a, false], [b, false], [a, true]]);
  remove();
  registry.touch(a);
  registry.shutdown();
  assert.equal(ended.length, 3);
});

test("heartbeats and hidden grace prevent premature expiry while crashes have a deadline", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  const advance = (ms: number) => { now += ms; t.mock.timers.tick(ms); };
  const registry = createSessions(() => now);
  const visible = registry.event(a, "open", 1, false)!;
  const hidden = registry.event(b, "open", 1, true)!;
  const crashed = registry.touch(c)!;
  advance(100_000);
  registry.event(a, "pulse", 2, false);
  advance(20_000);
  assert.equal(visible.aborted, false);
  assert.equal(crashed.aborted, true);
  advance(100_000);
  assert.equal(visible.aborted, true);
  assert.equal(hidden.aborted, false);
  registry.touch(b);
  advance(1_799_999);
  assert.equal(hidden.aborted, false);
  advance(1);
  assert.ok(hidden.aborted);
  registry.shutdown();
});

test("tab limit bounds outstanding timers and allows reuse after closure", () => {
  const registry = createSessions();
  for (let i = 0; i < 128; i++) assert.ok(registry.touch(i.toString(16).padStart(64, "0")));
  assert.equal(registry.touch(a), undefined);
  registry.event("0".repeat(64), "close", 1, false);
  assert.ok(registry.touch(a));
  registry.shutdown();
});

// In-process Connect requests only. No listener, browser, auth or provider.
async function post(handler: Connect.NextHandleFunction, url: string, tab = a,
  overrides: Record<string, string> = {}, method = "POST", remoteAddress = "127.0.0.1") {
  const req = { url, method, socket: { localPort: 1420, remoteAddress }, headers: {
    host, origin: "http://" + host, "x-prismatik-desk": "1", "x-prismatik-tab": tab,
    "x-prismatik-sequence": "1", "x-prismatik-visibility": "visible", ...overrides,
  }};
  const res = { statusCode: 0, setHeader() {}, end() {} };
  await handler(req as never, res as never, () => { res.statusCode = 404; });
  return res.statusCode;
}

test("presence accepts only loopback, same-origin, bodyless POST with bounded metadata", async () => {
  const registry = createSessions(), handler = sessionHandler(registry);
  const path = "/__session/open";
  for (const [name, value] of [
    ["host", "localhost:1420"], ["origin", "https://example.invalid"], ["content-length", "1"],
    ["transfer-encoding", "chunked"], ["x-prismatik-desk", "0"], ["x-prismatik-tab", "unknown"],
    ["x-prismatik-visibility", "minimized"], ["x-prismatik-sequence", "0"], ["x-prismatik-sequence", "1.2"],
    ["x-prismatik-sequence", "9999999999999999"],
  ]) assert.equal(await post(handler, path, a, { [name]: value }), 403);
  assert.equal(await post(handler, path, a, {}, "GET"), 403);
  assert.equal(await post(handler, path, a, {}, "POST", "192.0.2.1"), 403);
  assert.equal(await post(handler, path + "?ignored"), 403);
  assert.equal(await post(handler, "/unrelated"), 404);
  assert.equal(await post(handler, path), 204);
  const signal = registry.touch(a)!;
  assert.equal(await post(handler, "/__session/close", a, { "x-prismatik-sequence": "2" }), 204);
  assert.ok(signal.aborted);
  registry.shutdown();
});

test("mount, visibility, pagehide, pageshow and cleanup send ordered bodyless messages", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const calls: Array<{ path: string; init: RequestInit; headers: Headers }> = [];
  const win = Object.assign(new EventTarget(), {
    location: new URL("http://" + host + "/workspace"),
    fetch: async (path: string, init: RequestInit) => {
      calls.push({ path, init, headers: new Headers(init.headers) });
      return new Response(null, { status: 204 });
    },
  });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  for (const [key, value] of Object.entries({ window: win, document: doc })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (prior) Object.defineProperty(globalThis, key, prior); else Reflect.deleteProperty(globalThis, key); });
  }
  const dispose = terminalSession();
  win.dispatchEvent(new Event("pageshow"));
  t.mock.timers.tick(25_000);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("pagehide"));
  t.mock.timers.tick(50_000);
  doc.hidden = false;
  win.dispatchEvent(new Event("pageshow"));
  dispose();
  win.dispatchEvent(new Event("pageshow"));
  t.mock.timers.tick(25_000);
  assert.deepEqual(calls.map(r => r.path), ["open", "pulse", "pulse", "close", "open", "close"].map(s => "/__session/" + s));
  assert.equal(new Set(calls.map(r => r.headers.get("x-prismatik-tab"))).size, 1);
  assert.match(calls[0].headers.get("x-prismatik-tab")!, /^[a-f0-9]{64}$/);
  assert.deepEqual(calls.map(r => Number(r.headers.get("x-prismatik-sequence"))), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(calls.map(r => r.init.keepalive), [false, false, true, true, false, true]);
  assert.equal(calls[2].headers.get("x-prismatik-visibility"), "hidden");
  assert.ok(calls.every(r => r.init.method === "POST" && !r.init.body && r.init.credentials === "omit"));
});

test("one closing tab releases only its pending work, then the last tab stops idle workers", async t => {
  const httpServer = new EventEmitter();
  const observed: string[] = [];
  const children: Array<{ stdin: PassThrough; stdout: PassThrough; killed: boolean }> = [];
  const time = Date.now();
  const plugin = contextBridge({
    env: { PRISMATIK_OFFLINE: "0", PRISMATIK_MARKET_STORE: resolve("nothing"),
      PRISMATIK_COINBASE_POLICY: resolve("policy"), PRISMATIK_CFTC_POLICY: resolve("other") },
    built: async () => true, observe: tab => observed.push(tab), clock: () => time,
    launch() {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        killed: false as boolean, kill() { this.killed = true; return true; },
      });
      children.push(child);
      return child as unknown as ChildProcessWithoutNullStreams;
    },
  });
  t.after(() => { sessions.shutdown(); httpServer.emit("close"); });
  let handler!: Connect.NextHandleFunction;
  const configure = plugin.configureServer;
  if (typeof configure !== "function") throw Error("missing hook");
  const use = (fn: Connect.NextHandleFunction) => { handler = fn; };
  await configure.call({} as never, { httpServer, middlewares: { use } } as never);
  const first = post(handler, "/__context/coinbase", a);
  const second = post(handler, "/__context/coinbase", b);
  const sole = post(handler, "/__context/cftc", a);
  await flush();
  assert.equal(children.length, 2);
  sessions.event(a, "close", 1, false);
  assert.equal(children[0].killed, false);
  assert.equal(children[1].killed, true);
  children[0].stdout.write(JSON.stringify({ provider: "coinbase", hash: a, observedAt: time,
    value: 1, unit: "USD", metric: "BTC-USD spot" }) + "\n");
  assert.deepEqual(await Promise.all([first, second, sole]), [503, 200, 503]);
  assert.deepEqual(observed, [b]);
  assert.equal(await post(handler, "/__context/coinbase", a), 403);
  sessions.event(b, "close", 1, false);
  assert.equal(children[0].stdin.writableEnded, true);
  assert.equal(children[0].killed, false);
});

test("recurring preferences persist only approved switches and attempt times, never collector or one-shot data", () => {
  let raw = "";
  const prefs = contextPreferences(() => ({ getItem: () => raw, setItem: (_, value) => { raw = value; } }));
  const info = readiness({ built: true, store: true, offline: false,
    providers: Object.fromEntries(contextProviders.map(id => [id, { policy: true, credentials: true }])) })!;
  prefs.remember("gdelt-us-trade", 99);
  prefs.remember("unmanaged" as never, 99);
  assert.equal(raw, "");
  prefs.remember("coinbase", 100);
  prefs.remember("sec-edgar", 101);
  prefs.remember("fred", 102);
  assert.deepEqual(JSON.parse(raw), { coinbase: 100, "sec-edgar": 101, fred: 102 });
  for (const status of [null, { ...info, built: false }, { ...info, offline: true }, { ...info, store: false }]) {
    assert.equal(prefs.resume(status, 200).size, 0);
  }
  info.providers["sec-edgar"].policy = false;
  info.providers.fred.credentials = false;
  assert.deepEqual([...prefs.resume(info, 200)], [["coinbase", 100]]);
  assert.deepEqual(JSON.parse(raw), { coinbase: 100 });
  prefs.remember("coinbase");
  assert.equal(prefs.resume(info, 200).size, 0);
  for (raw of ["null", "[1]", "{", '{"coinbase":1,"gdelt":1}', '{"coinbase":"1"}', '{"coinbase":500}']) {
    assert.equal(prefs.resume(info, 200).size, 0);
  }
  const denied = contextPreferences(() => { throw Error("denied"); });
  denied.remember("fred", 100);
  assert.equal(denied.resume(info, 200).size, 0);
});
