import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Connect } from "vite";
import { collectorUntil, newsBridge } from "../news-bridge.ts";

const now = Date.parse("2026-12-16T18:00:00Z");
const period = 900_000;
const start = now - period;
const status = {
  start, until: start + 86_400_000, attempts: 1, successes: 1, failures: 0,
  source: "gdelt", last: start, next: start + 70_000, status: "ok", heartbeat: start + 500,
};
const hits = { at: now - 2 * period, value: 0, total: 2 };
const score = { at: now - period, value: -4.2 };
const countRow = { id: "gdelt", observedAt: now - 1, hash: "a".repeat(64), bins: [hits] };
const toneRow = { id: "gdelt-us-jobs-tone", observedAt: now, hash: "b".repeat(64), bins: [score] };
const summary = {
  records: [countRow, toneRow], count: 2, head: "c".repeat(64), root: "d".repeat(64),
};

// Fake both Vite and the reader. Never open a socket or access the operator profile.
async function fixture(t: TestContext, preview = false) {
  const dir = await mkdtemp(join(tmpdir(), "prismatik-news-"));
  t.after(async () => {
    assert.equal(dirname(dir), tmpdir());
    assert.ok(isAbsolute(dir) && basename(dir).startsWith("prismatik-news-"));
    await rm(dir, { recursive: true, force: true });
  });
  const store = join(dir, "batches");
  const save = (data: unknown) => writeFile(join(dir, "status.json"),
    typeof data === "string" ? data : JSON.stringify(data));
  const state = {
    time: now,
    calls: 0,
    raw: Buffer.from(JSON.stringify(summary)),
    wait: Promise.resolve(),
  };
  const plugin = newsBridge({
    dir, clock: () => state.time,
    run: async (file, args, options) => {
      ++state.calls;
      assert.ok(isAbsolute(file));
      assert.match(file, /target[\\/]debug[\\/]context_desk(?:\.exe)?$/);
      assert.deepEqual(args, ["--history"]);
      assert.deepEqual(options.env, { SystemRoot: process.env.SystemRoot, PRISMATIK_NEWS_STORE: store });
      assert.ok(options.timeout > 0 && options.timeout <= 20_000 && options.windowsHide);
      assert.equal(options.maxBuffer, 8 * 1024 * 1024);
      await state.wait;
      return state.raw;
    },
  });
  let handler!: Connect.NextHandleFunction;
  const hook = preview ? plugin.configurePreviewServer : plugin.configureServer;
  if (typeof hook !== "function") throw Error("Missing Vite middleware");
  const use = (fn: Connect.NextHandleFunction) => { handler = fn; };
  await hook.call({} as never, { middlewares: { use } } as never);
  async function post(headers: Record<string, unknown> = {}, url = "/__news/history",
    method = "POST", remoteAddress = "127.0.0.1") {
    const req = {
      method, url, socket: { localPort: 1420, remoteAddress },
      headers: {
        host: "127.0.0.1:1420", origin: "http://127.0.0.1:1420",
        "x-prismatik-desk": "1", "x-prismatik-tab": "ab".repeat(32), ...headers,
      },
    };
    const received: Record<string, string> = {};
    let data = "";
    const res = {
      statusCode: 0,
      setHeader(key: string, value: string) { received[key] = value; },
      end(text: string) { data = text; },
    };
    await handler(req as never, res as never, () => { res.statusCode = 404; });
    if (res.statusCode !== 404) {
      assert.equal(received["Cache-Control"], "no-store");
      assert.equal(received["X-Content-Type-Options"], "nosniff");
    }
    return { status: res.statusCode, body: data && JSON.parse(data) };
  }
  return { dir, store, save, state, post };
}

test("stop requires the current session, cannot arm a future stop or modify data",async t=>{
  const {post,save,state,dir}=await fixture(t);
  await save(status);
  const url="/__news/stop";
  const headers={"x-prismatik-session":String(start)};
  assert.equal((await post({...headers,origin:"https://example.invalid"},url)).status,403);
  assert.equal((await post({"x-prismatik-session":String(start+1)},url)).status,409);
  assert.equal((await post(headers,url)).status,202);
  assert.equal((await post(headers,url)).status,202);
  const {readdir}=await import("node:fs/promises");
  assert.deepEqual((await readdir(dir)).sort(),["status.json","stop-"+start]);
  assert.equal(state.calls,0);
});

test("only a bodyless POST from the same loopback origin and desk can invoke history", async t => {
  const { store, post, state } = await fixture(t);
  await mkdir(store);
  for (const headers of [
    { origin: undefined }, { origin: "https://127.0.0.1:1420" }, { host: "localhost:1420" },
    { "x-prismatik-desk": "" }, { "x-prismatik-tab": "a".repeat(63) },
    { "x-prismatik-tab": ["f".repeat(64)] }, { "transfer-encoding": "chunked" },
    { "content-length": "1" },
  ]) assert.equal((await post(headers)).status, 403);
  assert.equal((await post({}, undefined, "GET")).status, 403);
  assert.equal((await post({}, undefined, "POST", "::1")).status, 403);
  assert.equal((await post({}, "/__news/history?path=/")).status, 400);
  assert.equal((await post({}, "/__news/write")).status, 400);
  assert.equal((await post({}, "/workspace")).status, 404);
  assert.equal(state.calls, 0);
});

test("preview serves genesis without a configured archive or binary, then refreshes in five seconds", async t => {
  const { dir, store, state, save, post } = await fixture(t, true);
  assert.equal(await collectorUntil(now, dir), 0);
  const zero = "0".repeat(64);
  const initial = await post();
  assert.deepEqual(initial, { status: 200, body: { status: null, records: [], count: 0, head: zero, root: zero } });
  await mkdir(store);
  await save(status);
  state.time += 4999;
  assert.deepEqual(await post(), initial);
  assert.equal(state.calls, 0);
  assert.equal(await collectorUntil(now, dir), status.until);
  ++state.time;
  assert.deepEqual(await post(), { status: 200, body: { status, ...summary } });
  assert.equal(state.calls, 1);
});

test("concurrent requests use one isolated reader, hide failures and permit recovery", async t => {
  const { store, state, post } = await fixture(t);
  await mkdir(store);
  let release!: () => void;
  state.wait = new Promise<void>(resolve => { release = resolve; });
  const both = Promise.all([post(), post()]);
  release();
  for (const reply of await both) assert.deepEqual(reply, { status: 200, body: { status: null, ...summary } });
  assert.equal(state.calls, 1);
  state.time += 5000;
  state.raw = Buffer.from('{"error":"private reader diagnostic"}');
  assert.deepEqual(await post(), { status: 503, body: { error: "unavailable" } });
  state.raw = Buffer.from(JSON.stringify(summary));
  assert.equal((await post()).status, 200);
  assert.equal(state.calls, 3);
});

test("manual checks respect heartbeat-independent grants and retry delays even after stop or expiry", async t => {
  const { dir, save } = await fixture(t);
  for (const phase of ["waiting", "requesting", "busy", "data", "network", "ok"]) {
    await save({ ...status, status: phase });
    assert.equal(await collectorUntil(status.until - 1, dir), status.until);
    assert.equal(await collectorUntil(status.until, dir), 0);
  }
  const next = status.until + 300_000;
  for (const phase of ["policy", "denied", "credentials", "storage", "stopped", "expired"]) {
    await save({ ...status, status: phase });
    assert.equal(await collectorUntil(now, dir), 0);
    await save({ ...status, next, status: phase });
    assert.equal(await collectorUntil(now, dir), next);
    assert.equal(await collectorUntil(next, dir), 0);
  }
  await save({ ...status, next, status: "busy" });
  assert.equal(await collectorUntil(now, dir), next);
  assert.equal(await collectorUntil(status.until + 1, dir), next);
});

test("bad status files block probes and the bridge fails closed without exposing fields", async t => {
  const { dir, store, state, post, save } = await fixture(t);
  await mkdir(store);
  for (const data of [
    "{", " ".repeat(4097), JSON.stringify(status).replace("{", '{"status":"stopped",'),
    { ...status, token: "secret" }, { ...status, status: "unknown" }, { ...status, source: "fred" },
    { ...status, attempts: -1 }, { ...status, failures: 2 }, { ...status, heartbeat: now + 1 },
    { ...status, until: status.until + 1 }, { ...status, next: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await save(data);
    await assert.rejects(collectorUntil(now, dir), /^Error: News history unavailable$/);
    assert.deepEqual(await post(), { status: 503, body: { error: "unavailable" } });
  }
  assert.equal(state.calls, 0);
});

test("reject malformed, oversized, incomplete or out-of-order reader data as a whole", async t => {
  const { state, store, post } = await fixture(t);
  await mkdir(store);
  const count = (changes: object) => ({ ...summary, records: [{ ...countRow, ...changes }, toneRow] });
  const tone = (changes: object) => ({ ...summary, records: [countRow, { ...toneRow, ...changes }] });
  for (const data of [
    { ...summary, extra: 1 }, { ...summary, root: "0".repeat(64) }, { ...summary, head: "a" },
    { ...summary, count: 3 }, { ...summary, count: 1.5 }, { ...summary, count: 100_001 },
    { ...summary, records: [toneRow, countRow] }, count({ observedAt: now }), tone({ observedAt: now + 1 }),
    count({ id: "coingecko" }), tone({ id: "gdelt-tone-tone" }), count({ hash: "A".repeat(64) }),
    count({ raw: "discard" }), count({ bins: [] }), count({ bins: [hits, hits] }),
    count({ bins: Array(97).fill(hits) }), count({ bins: [{ ...hits, at: hits.at - 1 }] }),
    count({ bins: [{ ...hits, at: score.at }] }), count({ bins: [{ ...hits, at: now - 99 * period }] }),
    count({ bins: [{ ...hits, value: -1 }] }), count({ bins: [{ ...hits, value: 0.5 }] }),
    count({ bins: [{ ...hits, value: 3 }] }), count({ bins: [{ ...hits, total: 0 }] }),
    count({ bins: [{ ...hits, total: Number.MAX_SAFE_INTEGER + 1 }] }),
    tone({ bins: [{ ...score, total: 1 }] }), tone({ bins: [{ ...score, value: "2" }] }),
    tone({ bins: [{ ...score, value: -100.01 }] }), tone({ bins: [{ ...score, value: 101 }] }),
  ]) {
    state.raw = Buffer.from(JSON.stringify(data));
    assert.deepEqual(await post(), { status: 503, body: { error: "unavailable" } });
  }
  state.raw = Buffer.from(JSON.stringify(summary).padEnd(8 * 1024 * 1024 + 1));
  assert.equal((await post()).status, 503);
  const sparse = count({ bins: [{ ...hits, at: hits.at - 2 * period }, hits] });
  state.raw = Buffer.from(JSON.stringify(sparse));
  assert.deepEqual(await post(), { status: 200, body: { status: null, ...sparse } });
});
