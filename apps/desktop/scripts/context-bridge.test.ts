import assert from "node:assert/strict";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import type { Connect } from "vite";
import { contextBridge } from "../context-bridge.ts";
import { contextMaxAge, contextProviders, isNews, newsIds, readContext, type ContextReading } from "../src/lib/context.ts";

const now = Date.parse("2026-12-16T18:00:00Z");
const day = "2026-12-15";
const time = "2026-12-16T17:59:58Z";
const bin = "2026-12-16T17:30:00Z";
const cases: Record<string, [string, number, string, string?]> = {
  coingecko: ["BTC spot", 77000.25, "USD", time],
  coinbase: ["BTC-USD spot", 77000.33, "USD"],
  "alpha-vantage": ["AAPL quote", 160.25, "USD", day],
  finnhub: ["AAPL quote", 161.75, "USD", time],
  fred: ["10Y Treasury yield", -0.05, "%", day],
  "sec-edgar": ["Apple total assets", 299000000000, "USD", day],
  cftc: ["Gold futures open interest", 380000, "contracts", day],
  gdelt: ["Bitcoin news mentions", 0, "articles", bin],
  "gdelt-us-stocks": ["US stock market", 1, "articles", bin],
  "gdelt-us-jobs": ["US jobs", 2, "articles", bin],
  "gdelt-us-prices": ["US inflation", 3, "articles", bin],
  "gdelt-us-energy": ["US energy", 4, "articles", bin],
  "gdelt-us-tech": ["US technology", 5, "articles", bin],
  "gdelt-us-trade": ["US trade", 6, "articles", bin],
  "gdelt-us-weather": ["US weather", 7, "articles", bin],
  "finnhub-news": ["Market news", 32, "articles", "2026-12-16T17:00:00Z"],
  "finnhub-crypto": ["Crypto news", 0, "articles", "2026-12-16T17:00:00Z"],
  "bls-cpi": ["US CPI-U", 328.123, "index", "2026-11-01"],
  "sec-filings": ["Apple 8-K", 2, "filings", day],
};
function reading(provider: string, observedAt = now): ContextReading {
  const [metric, value, unit, asOf] = cases[provider];
  return { provider, metric, value, unit, observedAt, hash: "a".repeat(64), ...(asOf ? { asOf } : {}) };
}
const prefix = (id: string) => "PRISMATIK_" + id.toUpperCase().replaceAll("-", "_");
const keyed = ["coingecko", "fred", "alpha-vantage", "sec-edgar", "finnhub", "finnhub-news", "finnhub-crypto", "sec-filings"];

// The only listener is a private loopback test server. Both process creation
// and binary discovery are replaced, including on malformed/denied requests.
async function desk(t: TestContext, preview = false, timeout = 2000) {
  const env: NodeJS.ProcessEnv = {
    SystemRoot: resolve("system"), PRISMATIK_MARKET_STORE: resolve("test-store"),
    unrelated: "another-secret", PRISMATIK_OFFLINE: "0",
  };
  for (const id of Object.keys(cases)) {
    env[prefix(id) + "_POLICY"] = resolve("policy-" + id);
    env[prefix(id) + "_KEY"] = "fixture-secret-" + id;
  }
  const events = new EventEmitter();
  const state = { built: true, time: now, held: false, raw: "", reserved:0 };
  const calls: { line: string; reply: PassThrough }[] = [];
  const children: { env: NodeJS.ProcessEnv; killed: boolean; ended: boolean }[] = [];
  const plugin = contextBridge({
    env, timeout, elapsed: () => state.time - now, clock: () => state.time,reservedUntil:async()=>state.reserved,
    built: async () => { events.emit("checked"); return state.built; },
    launch(exe, vars) {
      assert.ok(isAbsolute(exe));
      assert.match(exe, /target[\\/]debug[\\/]context_desk(?:\.exe)?$/);
      const info = { env: vars, killed: false, ended: false };
      children.push(info);
      const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), {
        stdin, stdout, stderr,
        kill() { info.killed = true; return true; },
      });
      stdin.once("finish", () => { info.ended = true; child.emit("close", 0); });
      stdin.on("data", part => {
        const line = part.toString();
        calls.push({ line, reply: stdout });
        events.emit("sent");
        stderr.write("private diagnostic");
        if (!state.held) {
          const body = state.raw || JSON.stringify(reading(JSON.parse(line).provider, state.time)) + "\r\n";
          stdout.write(body.slice(0, 4));
          stdout.write(body.slice(4));
        }
      });
      return child as unknown as ChildProcessWithoutNullStreams;
    },
  });
  const server = createServer();
  const use = (handler: Connect.NextHandleFunction) => server.on("request", (req, res) =>
    handler(req, res, () => res.writeHead(404).end()));
  const configure = preview ? plugin.configurePreviewServer : plugin.configureServer;
  assert.equal(typeof configure, "function");
  if (typeof configure !== "function") throw Error("missing hook");
  await configure.call({} as never, { httpServer: server, middlewares: { use } } as never);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(children.every(c => c.killed || c.ended));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const headers = { origin, "X-Prismatik-Desk": "1", "X-Prismatik-Tab": "ab".repeat(32) };
  const post = (id: string, options: RequestInit = {}) => fetch(origin + "/__context/" + id, {
    method: "POST", headers, ...options, redirect: "error", signal: AbortSignal.timeout(5000),
  });
  return { env, events, state, children, calls, headers, post };
}

test("context checks require exact local POST routes, UI marker, tab capability and no input", async t => {
  const { post, headers, calls, children } = await desk(t);
  for (const options of [
    { method: "GET" }, { body: "payload" }, { headers: { origin: headers.origin } },
    { headers: { ...headers, origin: "https://example.invalid" } },
    { headers: { ...headers, "X-Prismatik-Tab": "bad" } },
    { headers: { ...headers, "X-Prismatik-Desk": "0" } },
  ]) {
    for (const id of ["status", "fred"]) {
      const res = await post(id, options);
      assert.equal(res.status, 403);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(await res.json(), { error: "denied" });
    }
  }
  for (const id of ["status?x=1", "fred?q=1", "Fred", "coinbase/foo", "__proto__", "constructor", "alpaca",
    "gdelt-us", "gdelt-us-jobs?q=1", "gdelt-us-custom"]) {
    assert.equal((await post(id)).status, 400);
  }
  assert.equal(children.length + calls.length, 0);
});

test("status reports boolean presence only and gates offline, missing, UNC and unconfigured sources", async t => {
  const { post, state, env, children } = await desk(t, true);
  assert.deepEqual(contextProviders, Object.keys(cases));
  const expected = Object.fromEntries(contextProviders.map(id => [id, { policy: true, credentials: true }]));
  assert.deepEqual(await (await post("status")).json(), { built: true, offline: false, store: true, providers: expected });
  delete env.PRISMATIK_FRED_KEY;
  env.PRISMATIK_COINBASE_POLICY = "\\\\private\\policy";
  env.PRISMATIK_ALPHA_VANTAGE_POLICY = "relative";
  const status = await (await post("status")).json();
  assert.deepEqual(status.providers.fred, { policy: true, credentials: false });
  assert.deepEqual(status.providers.coinbase, { policy: false, credentials: true });
  for (const id of ["coinbase", "alpha-vantage"]) assert.deepEqual(await (await post(id)).json(), { error: "policy" });
  assert.deepEqual(await (await post("fred")).json(), { error: "credentials" });
  env.PRISMATIK_MARKET_STORE = "//private/share";
  assert.deepEqual(await (await post("gdelt")).json(), { error: "policy" });
  state.built = false;
  assert.deepEqual(await (await post("gdelt")).json(), { error: "unavailable" });
  env.PRISMATIK_OFFLINE = "1";
  assert.equal((await (await post("status")).json()).offline, true);
  assert.deepEqual(await (await post("gdelt")).json(), { error: "offline" });
  assert.equal(children.length, 0);
});

test("one narrow NDJSON request per provider, credential isolation, persistent governance and cooldown", async t => {
  const { post, state, children, calls, env } = await desk(t);
  const providers = contextProviders.filter(id => !isNews(id) || id === "gdelt");
  for (const id of providers) {
    assert.deepEqual(await (await post(id)).json(), reading(id));
    assert.equal(calls.at(-1)!.line, JSON.stringify({ provider: id }) + "\n");
    const key = prefix(id) + "_KEY", policy = prefix(id) + "_POLICY";
    assert.deepEqual(children.at(-1)!.env, {
      SystemRoot: env.SystemRoot, PRISMATIK_MARKET_STORE: env.PRISMATIK_MARKET_STORE,
      PRISMATIK_OFFLINE: "0", [policy]: env[policy], ...(keyed.includes(id) ? { [key]: env[key] } : {}),
    });
  }
  state.time += 59_999;
  const limited = await post("fred");
  assert.equal(limited.status, 429);
  assert.deepEqual(await limited.json(), { error: "busy" });
  assert.equal(calls.length, providers.length);
  state.time++;
  assert.deepEqual(await (await post("fred")).json(), reading("fred", state.time));
  assert.equal(children.length, providers.length);
  assert.equal(calls.length, providers.length + 1);
  state.time += 60_000;
  env.PRISMATIK_FRED_KEY = "rotated-fixture";
  assert.equal((await post("fred")).status, 200);
  assert.equal(children.length, providers.length + 1);
  assert.equal(children[providers.indexOf("fred")].killed, true);
});

test("CPI checks share an hour of cooldown across tabs and cannot consume GDELT slots",async t=>{
  const {post,state,calls,headers}=await desk(t);
  assert.equal((await post("bls-cpi")).status,200);
  state.time+=3_599_999;
  assert.equal((await post("bls-cpi",{headers:{...headers,"X-Prismatik-Tab":"12".repeat(32)}})).status,429);
  assert.equal(calls.length,1);
  assert.equal((await post("gdelt")).status,200);
  state.time++;
  assert.equal((await post("bls-cpi")).status,200);
  assert.equal(calls.length,3);
});

test("GDELT topic policies and replies stay isolated while all tabs share one minute of cooldown", async t => {
  const { post, headers, state, children, calls, env } = await desk(t, true);
  const secondTab = { headers: { ...headers, "X-Prismatik-Tab": "cd".repeat(32) } };
  const policy = env.PRISMATIK_GDELT_US_JOBS_POLICY;
  delete env.PRISMATIK_GDELT_US_JOBS_POLICY;
  const { providers } = await (await post("status")).json();
  assert.equal(providers["gdelt-us-jobs"].policy, false);
  assert.equal(providers.gdelt.policy, true);
  assert.deepEqual(await (await post("gdelt-us-jobs")).json(), { error: "policy" });
  assert.equal(children.length, 0);
  env.PRISMATIK_GDELT_US_JOBS_POLICY = policy;

  for (const [i, id] of newsIds.entries()) {
    if (i > 0) {
      state.time += 59_999;
      const blocked = await post(id, secondTab);
      assert.equal(blocked.status, 429);
      assert.deepEqual(await blocked.json(), { error: "cooldown" });
      assert.equal(calls.length, i);
      assert.equal(children.length, i);
      state.time++;
    }
    assert.deepEqual(await (await post(id)).json(), reading(id, state.time));
    assert.equal(calls[i].line, JSON.stringify({ provider: id }) + "\n");
    const policy = prefix(id) + "_POLICY";
    assert.deepEqual(children[i].env, {
      SystemRoot: env.SystemRoot, PRISMATIK_MARKET_STORE: env.PRISMATIK_MARKET_STORE,
      PRISMATIK_OFFLINE: "0", [policy]: env[policy],
    });
  }
  state.time += 60_000;
  state.raw = JSON.stringify(reading("gdelt-us-trade", state.time)) + "\n";
  assert.deepEqual(await (await post("gdelt-us-jobs")).json(), { error: "data" });
  assert.equal(children.length, newsIds.length);
  assert.equal(children[newsIds.indexOf("gdelt-us-jobs")].killed, true);
});

test("a GDELT busy reply starts five minutes of shared backoff at receipt, without affecting other providers", async t => {
  const { post, events, state, calls, env } = await desk(t);
  state.held = true;
  const sent = once(events, "sent");
  const first = post("gdelt-us-jobs");
  await sent;
  state.time += 7_000;
  calls[0].reply.write(JSON.stringify({ error: "busy" }) + "\n");
  state.held = false;
  const busy = await first;
  assert.equal(busy.status, 429);
  assert.deepEqual(await busy.json(), { error: "busy" });
  state.time += 299_999;
  env.PRISMATIK_GDELT_US_JOBS_POLICY = resolve("rotated-test-policy");
  for (const id of ["gdelt-us-jobs", "gdelt", "gdelt-us-weather"]) {
    const res = await post(id);
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error: "cooldown" });
  }
  assert.equal(calls.length, 1);
  assert.deepEqual(await (await post("fred")).json(), reading("fred", state.time));
  state.time++;
  assert.deepEqual(await (await post("gdelt")).json(), reading("gdelt", state.time));
  assert.equal(calls.length, 3);
});

test("the background grant and a provider Retry-After block concurrent manual checks",async t=>{
  const {post,state,calls}=await desk(t);
  state.reserved=now+700000;
  assert.equal((await post("gdelt")).status,429);
  assert.equal(calls.length,0);
  state.time=state.reserved;
  state.raw=JSON.stringify({error:"busy",retryAfter:720})+"\n";
  assert.deepEqual(await (await post("gdelt")).json(),{error:"busy",retryAfter:720});
  state.time+=719999;
  assert.deepEqual(await (await post("gdelt-us-stocks")).json(),{error:"cooldown"});
  assert.equal(calls.length,1);
});

test("simultaneous checks share the same in-flight observation across tabs", async t => {
  const { post, headers, events, state, calls } = await desk(t);
  state.held = true;
  const sent = once(events, "sent");
  const first = post("gdelt");
  await sent;
  const other = await post("gdelt-us-tech", { headers: { ...headers, "X-Prismatik-Tab": "cd".repeat(32) } });
  assert.equal(other.status, 429);
  assert.deepEqual(await other.json(), { error: "cooldown" });
  const checked = once(events, "checked");
  const second = post("gdelt", { headers: { ...headers, "X-Prismatik-Tab": "cd".repeat(32) } });
  await checked;
  await new Promise<void>(done => setImmediate(done));
  assert.equal(calls.length, 1);
  calls[0].reply.write(JSON.stringify(reading("gdelt")) + "\n");
  for (const result of await Promise.all([first, second])) assert.deepEqual(await result.json(), reading("gdelt"));
});

test("rejects malformed, oversized, pre-request or foreign readings without exposing diagnostics", async t => {
  const { post, state } = await desk(t);
  for (const payload of [
    "{bad", "x".repeat(5000), "{}\n{}", JSON.stringify({ ...reading("fred"), detail: "secret" }),
    JSON.stringify(reading("coinbase")), JSON.stringify({ error: "private path" }),
    JSON.stringify({ error: "policy", secret: "private" }), JSON.stringify({ error: "cooldown" }),
  ]) {
    state.raw = payload + "\n";
    const response = await post("fred");
    assert.equal(response.status, 503);
    assert.match(await response.text(), /^\{"error":"(data|unavailable)"\}$/);
    state.time += 60_000;
  }
  state.raw = JSON.stringify(reading("fred", state.time - 1)) + "\n";
  assert.deepEqual(await (await post("fred")).json(), { error: "data" });
  for (const code of ["policy", "credentials", "busy", "data", "denied", "unavailable", "timeout", "network", "upstream"]) {
    state.time += 60_000;
    state.raw = JSON.stringify({ error: code }) + "\n";
    assert.deepEqual(await (await post("fred")).json(), { error: code });
  }
});

test("only GDELT may return optional aggregate coverage for a completed bin", async t => {
  const { post, state } = await desk(t);
  const coverage = { total: 10, priorHits: 20, priorTotal: 100, bins: 95, minutes: 15 };
  const current = { ...reading("gdelt"), value: 10, asOf: "2026-12-16T17:45:00Z", coverage };
  state.raw = JSON.stringify(current) + "\n";
  assert.deepEqual(await (await post("gdelt")).json(), current);
  for (const id of newsIds) {
    const item = { ...reading(id), coverage };
    assert.deepEqual(readContext(item, id, now), item);
    const other = id === "gdelt" ? "gdelt-us-jobs" : "gdelt";
    assert.equal(readContext({ ...item, metric: reading(other).metric }, id, now), null);
    for (const asOf of ["2026-12-16T17:15:01Z", "2026-12-16T18:00:00Z"]) {
      assert.equal(readContext({ ...reading(id), asOf }, id, now), null);
    }
  }
  for (const id of contextProviders.filter(id => !isNews(id))) {
    assert.equal(readContext({ ...reading(id), coverage }, id, now), null);
  }
  for (const valid of [
    { ...coverage, bins: 2, priorHits: 0, priorTotal: 2 },
    { ...coverage, priorHits: 100 }, { ...coverage, total: Number.MAX_SAFE_INTEGER },
  ]) {
    const data = { ...current, value: 0, coverage: valid };
    assert.deepEqual(readContext(data, "gdelt", now), data);
  }
  const invalid: unknown[] = [
    null, undefined, false, [], "private", {}, { ...coverage, extra: "private" },
    { ...coverage, total: 0 }, { ...coverage, total: 9 }, { ...coverage, priorTotal: 0 },
    { ...coverage, priorTotal: 94 }, { ...coverage, priorHits: -1 }, { ...coverage, priorHits: 101 },
    { ...coverage, bins: 1 }, { ...coverage, bins: 96 }, { ...coverage, minutes: 60 },
  ];
  for (const key of Object.keys(coverage)) {
    invalid.push(Object.fromEntries(Object.entries(coverage).filter(([name]) => name !== key)));
    for (const value of [0.5, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "20"]) {
      invalid.push({ ...coverage, [key]: value });
    }
  }
  for (const bad of invalid) assert.equal(readContext({ ...current, coverage: bad }, "gdelt", now), null);
  assert.equal(readContext({ ...current, asOf: "2026-12-16T17:45:01Z" }, "gdelt", now), null);
  state.time += 60_000;
  state.raw = JSON.stringify({ ...current, observedAt: state.time, coverage: { ...coverage, extra: "private" } }) + "\n";
  assert.deepEqual(await (await post("gdelt")).json(), { error: "data" });
});

test("kills an unresponsive child, ignores its late replies and never auto-retries", async t => {
  const { post, state, calls, children } = await desk(t, false, 30);
  state.held = true;
  assert.deepEqual(await (await post("cftc")).json(), { error: "unavailable" });
  assert.equal(children[0].killed, true);
  calls[0].reply.write(JSON.stringify(reading("cftc")) + "\n");
  assert.equal((await post("cftc")).status, 429);
  assert.equal(calls.length, 1);
  state.time += 60_000;
  state.held = false;
  assert.deepEqual(await (await post("cftc")).json(), reading("cftc", state.time));
  assert.equal(children.length, 2);
});

test("shared reading guard enforces all scalar contracts and exact calendar dates", () => {
  for (const id of contextProviders) {
    const good = reading(id);
    assert.deepEqual(readContext(good, id, now + contextMaxAge - 1), good);
    assert.equal(readContext(good, id, now + contextMaxAge), null);
    assert.equal(readContext(good, id, now - 1), null);
    for (const wrong of [{ provider: "wrong" }, { unit: "" }, { hash: "ab" }, { metric: "extra" },
      { value: NaN }, { value: "2" }, { asOf: "2026-02-29" }, { asOf: "2026-12-16T19:00:00Z" },
      { asOf: "2027-01-01" }, { raw: "forbidden" }]) {
      assert.equal(readContext({ ...good, ...wrong }, id, now), null, id + " " + JSON.stringify(wrong));
    }
    if (id !== "coinbase") assert.equal(readContext({ ...good, asOf: null }, id, now), null);
  }
  for (const [id, n] of [
    ["coingecko", 0], ["coinbase", 1e9 + 1], ["alpha-vantage", -1], ["finnhub", -3], ["fred", -101],
    ["sec-edgar", .5], ["cftc", 0], ["gdelt", -1], ["gdelt", Number.MAX_SAFE_INTEGER + 1],
  ] as const) assert.equal(readContext({ ...reading(id), value: n }, id, now), null);
});

