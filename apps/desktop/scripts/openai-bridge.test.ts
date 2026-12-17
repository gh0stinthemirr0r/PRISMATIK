import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { createOpenAIBridge, openAIHandler } from "../openai-bridge.ts";
import { sessions } from "../terminal-session.ts";
import { paperPrompt, scanRequest, type NewsLabel, type PaperVotes } from "../src/lib/paperAI.ts";
import { lesson } from "../src/lib/lessons.ts";
import { briefingPrompt } from "../src/lib/brief.ts";

const issuer = "https://auth.openai.com";
const api = "https://api.openai.com/v1";
const tab = "ab".repeat(32), other = "cd".repeat(32);
const client = "oaiapp_mock";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...pair.publicKey.export({ format: "jwk" }), kid: "offline", alg: "RS256", use: "sig" };
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const frame = (event: object) => "data: " + JSON.stringify(event) + "\r\n\r\n";

async function desk(t: TestContext, mode: "failure" | "paper" | "held" | "lesson" | "exchange" = "lesson") {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const base = resolve(tmpdir());
  const home = await mkdtemp(join(base, "prismatik-bridge-test-"));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, PRISMATIK_OFFLINE: process.env.PRISMATIK_OFFLINE };
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.PRISMATIK_OFFLINE = "0";
  const server = createServer();
  async function shutdown() {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  }
  t.after(async () => {
    await shutdown();
    sessions.shutdown();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.equal(dirname(home), base);
    await rm(home, { recursive: true, force: true });
  });
  assert.equal(homedir(), home);

  // The application sees only mocked provider responses. The test driver has
  // a separate HTTP client that cannot leave IPv4 loopback or follow redirects.
  const localFetch = globalThis.fetch;
  function local(url: string, init?: RequestInit) {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//);
    return localFetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) });
  }
  let nonce = "";
  const calls: { url: string; init: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url === issuer + "/api/accounts/oauth/token") {
      if (mode === "exchange") {
        release();
        return new Promise<Response>((_, reject) => {
          init.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
        });
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = { iss: issuer, sub: "mock-subject", aud: client, iat: now, exp: now + 600, nonce };
      const data = encode({ alg: key.alg, kid: key.kid }) + "." + encode(payload);
      return Response.json({
        id_token: data + "." + sign("RSA-SHA256", Buffer.from(data), pair.privateKey).toString("base64url"),
        access_token: "mock-token", expires_in: 600, token_type: "Bearer",
        scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
      });
    }
    if (url === issuer + "/.well-known/jwks.json") return Response.json({ keys: [key] });
    if (url === api + "/models") return Response.json({ models: [
      { slug: "hidden", display_name: "Hidden", visibility: "hidden" },
      { slug: "first-model", display_name: "First", visibility: "list" },
      { slug: "second-model", display_name: "Second", visibility: "list",
        ...(mode === "paper" ? { supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }],
          default_reasoning_level: "medium" } : {}) },
    ] });
    if (url !== api + "/responses") throw new Error("Unexpected provider request");
    if (mode === "held") await gate;
    if (mode === "paper" || mode === "held") {
      const prompt = JSON.parse(String(init.body)).input[0].content;
      const text = prompt.includes("ack=")
        ? "ack=gdelt:present|clear|routine_coverage" + (prompt.includes("trend=") ? "|trend|trend_rule" : "")
        : "abstain|split_vote";
      const content = [{ type: "output_text", text }];
      const output = [{ type: "message", role: "assistant", status: "completed", content }];
      const body = frame({type: "response.output_text.delta", delta: text}) +
        frame({type: "response.completed", response: { status: "completed", output }});
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    const body = frame({ type: "response.output_text.delta", delta: "SMA → " }) +
      frame({ type: "response.output_text.delta", delta: "a trailing mean." }) +
      frame(mode === "failure"
        ? { type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } }
        : { type: "response.completed" });
    const bytes = Buffer.from(body);
    const split = bytes.indexOf("→") + 1;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, split));
        controller.enqueue(bytes.subarray(split));
        controller.close();
      },
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  });

  const { plugin, recommend, scan, connected, session, research } = createOpenAIBridge();
  const use = (handler: ReturnType<typeof openAIHandler>) =>
    server.on("request", (req, res) => handler(req, res, () => res.writeHead(404).end()));
  if (mode === "paper" || mode === "held") {
    const configure = plugin.configureServer;
    assert.ok(typeof configure === "function");
    configure.call({} as ThisParameterType<typeof configure>,
      { httpServer: server, middlewares: { use } } as unknown as Parameters<typeof configure>[0]);
  } else use(openAIHandler(server));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  function post(action: string, key = tab, init?: RequestInit) {
    return local(origin + "/__coach/" + action, {
      method: "POST", headers: { origin, "x-prismatik-tab": key }, ...init,
    });
  }
  async function start() {
    const result = await post("new");
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const pending = await result.json();
    assert.equal(pending.state, "pending");
    const auth = new URL(pending.url);
    assert.equal(auth.origin, issuer);
    const target = new URL(auth.searchParams.get("redirect_uri")!);
    assert.notEqual(target.origin, origin);
    assert.equal(target.pathname, "/auth/callback");
    nonce = auth.searchParams.get("nonce")!;
    target.search = new URLSearchParams({
      client_id: client, state: auth.searchParams.get("state")!, code: "mock-code",
    }).toString();
    return target;
  }
  return { post, local, calls, start, origin, recommend, scan, connected, session, research, release, gate, shutdown };
}

test("tab shutdown aborts an in-flight authorization and closes the accepted callback socket",
  { timeout: 5000 }, async t => {
    const { local, post, start, calls, gate } = await desk(t, "exchange");
    const target = await start();
    const interrupted = assert.rejects(local(target.href));
    await gate;
    assert.equal(calls[0].init.signal?.aborted, false);
    sessions.event(tab, "close", 1, false);
    assert.equal(calls[0].init.signal?.aborted, true);
    await interrupted;
    assert.equal(calls.length, 1);
    assert.deepEqual(await (await post("status", other)).json(), { state: "off", registered: false });
  });

test("server shutdown closes the sign-in listener and an incomplete local HTTP connection",
  { timeout: 5000 }, async t => {
    const { local, start, shutdown, calls } = await desk(t);
    const target = await start();
    assert.equal(target.hostname, "127.0.0.1");
    const socket = createConnection({ host: "127.0.0.1", port: Number(target.port) });
    t.after(() => { socket.destroy(); });
    await once(socket, "connect");
    const closed = new Promise<void>(resolve => socket.once("close", () => resolve()));
    socket.on("error", () => {}); // A reset is also an acceptable forced shutdown.
    socket.write("GET /auth/callback HTTP/1.1\r\nHost: " + target.host + "\r\n");
    await shutdown();
    await closed;
    await assert.rejects(local(target.href));
    assert.equal(calls.length, 0);
  });

test("limits briefing requests to the connected tab and three anonymous bits",async t=>{
  const {post,local,start,calls}=await desk(t);
  const target=await start();
  assert.equal((await local(target.href)).status,200);
  assert.equal((await post("brief/0/110",other)).status,401);
  for(const code of ["BTC","110/ETH","11","0000","10x","110?extra=true"]){
    assert.equal((await post("brief/0/"+code)).status,400);
  }
  assert.equal(calls.length,3);
  assert.deepEqual(await (await post("brief/0/110")).json(),{text:"SMA → a trailing mean."});
  assert.equal(calls.length,4);
  assert.deepEqual(JSON.parse(String(calls[3].init.body)).input,[{role:"user",content:briefingPrompt("110")}]);
  assert.equal((await post("lesson/0/trend/1")).status,429);
});

test("connects a single tab through its own callback, streams one fixed lesson and disconnects", async t => {
  const { post, local, calls, start } = await desk(t);
  assert.deepEqual(await (await post("status")).json(), { state: "off", registered: false });
  const target = await start();
  assert.deepEqual(await (await post("status")).json(), { state: "pending", registered: false });
  const wrong = new URL(target);
  wrong.searchParams.set("state", "incorrect");
  assert.equal((await local(wrong.href)).status, 400);
  assert.equal((await local(target.href + "&state=duplicate")).status, 400);
  assert.equal((await local(target.href, { method: "POST" })).status, 400);
  assert.equal((await post("new", other)).status, 429);
  assert.equal(calls.length, 0);

  const response = await local(target.href);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await response.text(), /mock-|oaiapp_|access_token/);
  const connected = await (await post("status")).json();
  assert.ok(connected.expires > Date.now());
  assert.deepEqual(connected, { state: "connected", registered: true, models: ["First", "Second"], expires: connected.expires });
  assert.deepEqual(await (await post("status", other)).json(), { state: "off", registered: true });
  assert.equal((await post("lesson/1/trend/2", other)).status, 401);
  assert.equal(calls.length, 3);
  assert.deepEqual(await (await post("lesson/1/trend/2")).json(), { text: "SMA → a trailing mean." });
  assert.deepEqual(calls.map(c => c.url), [
    issuer + "/api/accounts/oauth/token", issuer + "/.well-known/jwks.json", api + "/models", api + "/responses",
  ]);
  for (const call of calls.slice(2)) {
    assert.equal(new Headers(call.init.headers).get("authorization"), "Bearer mock-token");
    assert.equal(call.init.redirect, "error");
  }
  assert.deepEqual(JSON.parse(String(calls[3].init.body)), {
    model: "second-model", store: false, stream: true, input: [{ role: "user", content: lesson("trend", 2) }],
  });
  assert.equal((await post("lesson/1/trend/2")).status, 429);
  assert.deepEqual(await (await post("disconnect")).json(), { state: "off", registered: true });
  assert.equal((await post("lesson/1/trend/2")).status, 401);
  assert.deepEqual(await (await post("forget")).json(), { state: "off", registered: false });
  assert.equal(calls.length, 4);
});

test("blocks cross-origin, invalid tab, request body, arbitrary prompts and offline access", async t => {
  const { post, calls, origin } = await desk(t);
  assert.equal((await post("new", tab, { method: "GET" })).status, 403);
  assert.equal((await post("new", tab, { headers: { origin } })).status, 403);
  assert.equal((await post("new", "bad-key")).status, 403);
  assert.equal((await post("new", tab, { headers: { origin: "https://example.invalid", "x-prismatik-tab": tab } })).status, 403);
  assert.equal((await post("lesson/0/hold/0", tab, { body: "custom prompt" })).status, 403);
  for (const path of ["lesson/0/custom/0", "lesson/0/trend/3", "lesson/0/hold/1?prompt=x", "orders", "responses"]) {
    assert.equal((await post(path)).status, 400);
  }
  process.env.PRISMATIK_OFFLINE = "1";
  for (const path of ["status", "new", "lesson/0/trend/1"]) {
    assert.deepEqual(await (await post(path)).json(), { state: "offline" });
  }
  assert.equal(calls.length, 0);
});

test("declined consent never exchanges a code or creates a registration", async t => {
  const { post, local, calls, start } = await desk(t);
  const target = await start();
  target.searchParams.set("error", "access_denied");
  await local(target.href);
  assert.deepEqual(await (await post("status")).json(), { state: "declined", registered: false });
  assert.equal(calls.length, 0);
});

test("withholds provisional text when an SSE stream reports a usage limit", async t => {
  const { post, local, calls, start } = await desk(t, "failure");
  await local((await start()).href);
  const response = await post("lesson/0/hold/0");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "limit" });
  assert.equal(calls.length, 4);
});

const votes: PaperVotes = { trend: "long", breakout: "flat", reversion: "long" };
const activity: NewsLabel[] = [{ id: "gdelt", activity: "present" }];

test("the account catalog controls effort for fixed lessons, briefs, scans and separate research", async t => {
  const { post, local, start, origin, calls, scan, research } = await desk(t, "paper");
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  await local((await start()).href);
  const state = await (await post("status")).json();
  assert.deepEqual(state.models, ["First", "Second"]);
  assert.deepEqual(state.reasoning, [{ levels: [] }, { levels: ["low", "medium"], preferred: "medium" }]);
  const ask = (path: string, effort: string) => post(path, tab, {
    headers: { origin, "x-prismatik-tab": tab, "x-prismatik-effort": effort },
  });
  assert.equal((await ask("lesson/0/trend/0", "low, high")).status, 400);
  assert.deepEqual(await (await ask("lesson/0/trend/0", "low")).json(), { error: "models" });
  assert.equal(calls.length, 3);
  for (const route of ["brief/1/010", "lesson/1/trend/0"]) {
    time += 5100;
    assert.equal((await ask(route, "medium")).status, 200);
    assert.deepEqual(JSON.parse(String(calls.at(-1)!.init.body)).reasoning, { effort: "medium" });
  }
  time += 5100;
  const signal = new AbortController().signal;
  await scan(tab, 1, activity, votes, signal, "low");
  assert.deepEqual(JSON.parse(String(calls.at(-1)!.init.body)).reasoning, { effort: "low" });
  await assert.rejects(research(tab, 1, "BTC", signal, "low"), { message: "busy" });
  assert.equal(calls.length, 6);
  time += 5100;
  // The mock returns text without a search call or citations.
  await assert.rejects(research(tab, 1, "BTC", signal, "low"), { message: "incomplete" });
  const body = JSON.parse(String(calls.at(-1)!.init.body));
  assert.deepEqual(body.tools, [{ type: "web_search", external_web_access: true }]);
  assert.deepEqual(body.reasoning, { effort: "low" });
  assert.equal(calls.length, 7);
});

test("the server-only combined scan uses one call and shares the tab and request budget", async t => {
  const { post, local, start, calls, scan, recommend, connected, session } = await desk(t, "paper");
  const signal = new AbortController().signal;
  const unmounted = createOpenAIBridge();
  assert.equal(unmounted.connected(tab), false);
  assert.equal(unmounted.session(tab), undefined);
  await assert.rejects(unmounted.scan(tab, 0, activity, votes, signal), { message: "unavailable" });
  const target = await start();
  assert.equal(connected(tab), false);
  assert.equal(session(tab), undefined);
  await assert.rejects(scan(tab, 1, activity, votes, signal), { message: "expired" });
  await local(target.href);
  assert.equal(connected(tab), true);
  assert.equal(connected(other), false);
  assert.equal(session(other), undefined);
  const identity = session(tab);
  assert.ok(identity && Object.isFrozen(identity));
  assert.deepEqual(Reflect.ownKeys(identity), []);
  assert.equal((await post("scan/0")).status, 400);
  await assert.rejects(scan(other, 1, activity, votes, signal), { message: "expired" });
  await assert.rejects(scan("bad", 1, activity, votes, signal), { message: "denied" });
  process.env.PRISMATIK_OFFLINE = "1";
  assert.equal(connected(tab), false);
  assert.equal(session(tab), undefined);
  await assert.rejects(scan(tab, 1, activity, votes, signal), { message: "unavailable" });
  process.env.PRISMATIK_OFFLINE = "0";
  const result = await scan(tab, 1, activity, votes, signal);
  assert.equal(result.verdict, "clear");
  assert.equal(result.decision?.choice, "trend");
  assert.equal(result.model, "second-model");
  assert.equal(result.decision?.responseHash, result.responseHash);
  assert.equal(session(tab), identity);
  assert.deepEqual(JSON.parse(String(calls[3].init.body)).input,
    [{ role: "user", content: scanRequest(activity, votes).prompt }]);
  await assert.rejects(recommend(tab, 1, votes, signal), { message: "busy" });
  await assert.rejects(scan(tab, 1, activity, undefined, signal), { message: "busy" });
  assert.equal((await post("lesson/1/trend/1")).status, 429);
  assert.equal(calls.length, 4);
});

test("same-tab sign-in replaces the opaque session and a stale session cannot clear a scan", async t => {
  const { post, local, start, calls, scan, connected, session } = await desk(t, "paper");
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  await local((await start()).href);
  const first = session(tab);
  assert.ok(first);
  await post("disconnect");
  assert.equal(session(tab), undefined);
  time += 3000;
  await local((await start()).href);
  assert.ok(session(tab));
  assert.notEqual(session(tab), first);
  const signal = new AbortController().signal;
  const result = await scan(tab, 0, activity, undefined, signal);
  assert.equal(result.verdict, "clear");
  assert.equal("decision" in result, false);
  const count = calls.length;
  time += 600_000;
  assert.equal(connected(tab), false);
  assert.equal(session(tab), undefined);
  await assert.rejects(scan(tab, 0, activity, votes, signal), { message: "expired" });
  assert.equal(calls.length, count);
});

test("disconnect cancels the combined scan before late output can clear a ballot", async t => {
  const { post, local, start, calls, scan, session, release } = await desk(t, "held");
  await local((await start()).href);
  const pending = scan(tab, 0, activity, votes, new AbortController().signal);
  assert.equal(calls.length, 4);
  await post("disconnect");
  assert.equal(session(tab), undefined);
  assert.equal(calls[3].init.signal?.aborted, true);
  release();
  await assert.rejects(pending, { message: "unavailable" });
  assert.equal(calls.length, 4);
});

test("only the signed-in tab can ask the server-only paper selector, with the shared usage cap", async t => {
  const { post, local, start, calls, recommend } = await desk(t, "paper");
  const signal = new AbortController().signal;
  const expired = { message: "expired" };
  await assert.rejects(recommend(tab, 0, votes, signal), expired);
  const target = await start();
  await assert.rejects(recommend(tab, 0, votes, signal), expired);
  await local(target.href);
  await assert.rejects(recommend(other, 0, votes, signal), expired);
  await assert.rejects(recommend("bad", 0, votes, signal), { message: "denied" });
  for (const path of ["paper", "paper/0/trend", "recommend", "responses"]) {
    assert.equal((await post(path)).status, 400);
  }
  process.env.PRISMATIK_OFFLINE = "1";
  await assert.rejects(recommend(tab, 0, votes, signal), { message: "unavailable" });
  process.env.PRISMATIK_OFFLINE = "0";
  assert.equal(calls.length, 3);
  const first = recommend(tab, 1, votes, signal);
  await assert.rejects(recommend(tab, 0, votes, signal), { message: "busy" });
  const decision = await first;
  assert.equal(decision.choice, "abstain");
  assert.equal(decision.rationale, "split_vote");
  assert.equal(decision.model, "second-model");
  assert.match(decision.promptHash, /^[a-f0-9]{64}$/);
  assert.match(decision.responseHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(JSON.parse(String(calls[3].init.body)), {
    model: "second-model", store: false, stream: true, input: [{ role: "user", content: paperPrompt(votes) }],
  });
  assert.equal((await post("lesson/0/hold/1")).status, 429);
  await post("disconnect");
  await assert.rejects(recommend(tab, 0, votes, signal), expired);
  assert.equal(calls.length, 4);
});

test("disconnect cancels an in-flight paper request and discards late provider output", async t => {
  const { post, local, start, calls, recommend, release } = await desk(t, "held");
  await local((await start()).href);
  const pending = recommend(tab, 0, votes, new AbortController().signal);
  assert.equal(calls.length, 4);
  await post("disconnect");
  assert.equal(calls[3].init.signal?.aborted, true);
  release();
  await assert.rejects(pending, { message: "unavailable" });
  assert.equal(calls.length, 4);
});

test("a lesson also consumes the shared budget and an unmounted plugin has no session", async t => {
  const signal = new AbortController().signal;
  await assert.rejects(createOpenAIBridge().recommend(tab, 0, votes, signal), { message: "unavailable" });
  const { post, local, start, calls, recommend } = await desk(t, "paper");
  await local((await start()).href);
  assert.equal((await post("lesson/0/hold/1")).status, 200);
  await assert.rejects(recommend(tab, 0, votes, signal), { message: "busy" });
  assert.equal(calls.length, 4);
});
