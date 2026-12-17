import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mockIPC } from "@tauri-apps/api/mocks";
import { contextProviders } from "../src/lib/context.ts";
import { terminalFetch } from "../src/lib/terminalFetch.ts";

const post = { method:"POST", headers:{ "X-Prismatik-Desk":"1" } };

function host(t: TestContext, url = "http://tauri.localhost", tauri = true) {
  const ipc: { command:string; args:Record<string, unknown> }[] = [];
  const http: { path:string; options:RequestInit }[] = [];
  const runtime = {
    location:new URL(url),
    fetch:async (path:string, options:RequestInit) => {
      http.push({ path, options });
      return Response.json({ ok:true });
    },
  };
  for (const [name, value] of Object.entries({ window:runtime, isTauri:tauri })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable:true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  let respond: (command:string) => unknown = () => ({ status:200, body:'{"ok":true}' });
  mockIPC((command,args) => {
    ipc.push({ command, args: args as Record<string, unknown> });
    return respond(command);
  });
  return { ipc, http, runtime, reply(fn:typeof respond) { respond = fn; } };
}

test("packaged origins send normalized request records to IPC, preserving JSON error statuses", async t => {
  const mock = host(t);
  mock.reply(() => ({ status:429, body:'{"error":"busy"}' }));
  for (const url of ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]) {
    mock.runtime.location = new URL(url);
    const response = await terminalFetch("/__market/setup/kraken", {
      method:"POST", headers:new Headers({ "X-Prismatik-Desk":"1", "X-Prismatik-Revision":"0" }),
    });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(await response.json(), { error:"busy" });
    const { command, args } = mock.ipc.at(-1)!;
    assert.equal(command, "terminal_request");
    assert.match(String(args.id), /^[a-f0-9]{32}$/);
    assert.deepEqual(args, { id:args.id, path:"/__market/setup/kraken",
      headers:{ "x-prismatik-desk":"1", "x-prismatik-revision":"0" } });
  }
  assert.equal(mock.http.length, 0);
  assert.equal(new Set(mock.ipc.map(c => c.args.id)).size, 3);
});

test("Vite in a regular browser uses a bodyless same-origin POST", async t => {
  const { http, ipc } = host(t, "http://127.0.0.1:1420/workspace", false);
  const signal = new AbortController().signal;
  const path = "/__session/close";
  const result = await terminalFetch(path, { method:"POST", credentials:"omit", keepalive:true, signal,
    headers:{ "X-Prismatik-Tab":"a".repeat(64), "X-Prismatik-Visibility":"hidden", "X-Prismatik-Sequence":"12" } });
  assert.equal(result.ok, true);
  assert.equal(ipc.length, 0);
  assert.deepEqual(http, [{ path, options:{ method:"POST", credentials:"omit", cache:"no-store",
    redirect:"error", mode:"same-origin", signal, keepalive:true, headers:{
      "x-prismatik-tab":"a".repeat(64), "x-prismatik-visibility":"hidden", "x-prismatik-sequence":"12",
    } } }]);
});

test("Tauri dev uses its app-owned connector even when Vite stays open", async t => {
  const { http, ipc } = host(t, "http://127.0.0.1:1420/workspace");
  await terminalFetch("/__session/open", post);
  assert.equal(ipc.length, 1);
  assert.equal(http.length, 0);
});

test("supports terminal routes while keeping watch symbols separate from analysis", async t => {
  const { ipc } = host(t);
  const paths = [
    "/__session/open", "/__session/pulse", "/__session/close", "/__market/setup/alpaca", "/__market/crypto/BTC/15",
    "/__market/stocks/AAPL/1", "/__watch/crypto/catalog", "/__watch/stocks/catalog/BRK.B",
    "/__watch/stocks/quotes/BRK.B,SPY", "/__watch/crypto/quotes/BTC,DOGE,1INCH",
    "/__news/history", "/__news/stop", "/__context/status", ...contextProviders.map(p => "/__context/" + p),
    "/__research/ETH/10", "/__coach/lesson/2/hold/0", "/__coach/brief/2/101",
    ...["status", "new", "returning", "disconnect", "forget"].map(action => "/__coach/" + action),
    "/__paper/preview/ETH/60/1788723456789/1000/ai-0",
    ...["feeds", "status", "approve", "decline", "discard", "performance", "risk"].map(action => "/__paper/" + action),
  ];
  for (const path of paths) assert.ok((await terminalFetch(path, post)).ok);
  assert.deepEqual(ipc.map(call => call.args.path), paths);
});

test("rejects foreign origins, unknown paths, unsafe headers, bodies, credentials and missing IPC", async t => {
  const { ipc, http, runtime } = host(t, "http://tauri.localhost", false);
  await assert.rejects(terminalFetch("/__session/open", post), /unavailable/);
  runtime.location = new URL("https://tauri.localhost.invalid/");
  await assert.rejects(terminalFetch("/__session/open", post), /denied/);
  runtime.location = new URL("http://localhost:1420");
  for (const path of [
    "/__watch/crypto/quotes/BTC,BTC", "/__watch/crypto/quotes/XBT", "/__watch/stocks/catalog/AAPL/..",
    "/__market/crypto/DOGE/5", "/__market/stocks/BTC/5", "/__research/DOGE/0", "/__paper/preview/DOGE/1/1788723456789/0/ai-1",
    "/__coach/%2e%2e", "/__news/history?extra=true", "/__context/arbitrary", "/__paper/approve#x",
    "/__session/open\n", "//external.invalid/__paper/status", "https://localhost/__news/history",
  ]) await assert.rejects(terminalFetch(path, post), /denied/);
  for (const options of [
    { method:"GET" }, { body:"" }, { credentials:"same-origin" }, { credentials:"include" },
    { headers:{ Authorization:"example" } }, { headers:{ "X-Prismatik-Unknown":"example" } },
    { headers:{ "X-Prismatik-Tab":"x".repeat(8193) } },
  ] as RequestInit[]) await assert.rejects(terminalFetch("/__paper/status", { ...post, ...options }), /denied/);
  assert.deepEqual([http.length, ipc.length], [0, 0]);
});

test("abort is immediate, cancels only the outstanding IPC id, and ignores late completions", async t => {
  const mock = host(t);
  const controller = new AbortController();
  let finish!: () => void;
  mock.reply(command => command === "terminal_request" ? new Promise(resolve => {
    finish = () => resolve({ status:200, body:'{}' });
  }) : Promise.reject(new Error("already closed")));
  const request = terminalFetch("/__paper/approve", { ...post, signal:controller.signal });
  controller.abort();
  await assert.rejects(request, { name:"AbortError" });
  finish();
  await assert.rejects(terminalFetch("/__paper/approve", { ...post, signal:controller.signal }), { name:"AbortError" });
  assert.deepEqual(mock.ipc.map(c => c.command), ["terminal_request", "terminal_cancel"]);
  assert.deepEqual(mock.ipc[1].args, { id:mock.ipc[0].args.id });
  assert.equal(mock.http.length, 0);
});

test("malformed native replies and ambiguous IPC failures never replay over HTTP", async t => {
  const mock = host(t);
  for (const value of [null, { status:302, body:"{}" }, { status:0, body:"" }, { status:200, body:{} }]) {
    mock.reply(() => value);
    await assert.rejects(terminalFetch("/__paper/decline", post), /unavailable/);
  }
  mock.reply(() => { throw new Error("internal details"); });
  await assert.rejects(terminalFetch("/__paper/decline", post), { message:"unavailable" });
  assert.equal(mock.ipc.length, 5);
  assert.equal(mock.http.length, 0);
});
