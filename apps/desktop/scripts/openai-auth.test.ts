import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { beforeEach, test, type TestContext } from "node:test";
import { beginAuthorization, forgetRegistration, hasRegistration } from "../openai-auth.ts";

const redirect = "http://127.0.0.1:1455/auth/callback";
const issuer = "https://auth.openai.com";
const client = "oaiapp_fixture";
const scopes = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const keypair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { ...keypair.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256", use: "sig" };
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
type Attempt = Awaited<ReturnType<typeof beginAuthorization>>;
let dir: string;

beforeEach(async t => {
  assert.ok("mock" in t);
  const base = resolve(tmpdir());
  const home = await mkdtemp(join(base, "prismatik-openai-test-"));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, PRISMATIK_OFFLINE: process.env.PRISMATIK_OFFLINE };
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.PRISMATIK_OFFLINE = "0";
  t.after(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.equal(dirname(home), base);
    await rm(home, { recursive: true, force: true });
  });
  assert.equal(homedir(), home);
  dir = join(home, ".prismatik");
  // No real requests, including on unexpected code paths.
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Network disabled"); });
});

function callback(attempt: Attempt) {
  return new URLSearchParams({ code: "offline-code", client_id: client, state: attempt.state });
}

function fixture(t: TestContext, pauseAt?: number) {
  const calls: { url: string; init: RequestInit }[] = [];
  let waiting!: () => void;
  const pending = new Promise<void>(resolve => { waiting = resolve; });
  let cancelled = false;
  let tokens: object = {};
  let jwks: object[] = [key];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (calls.length === pauseAt) return new Response(new ReadableStream({
      pull() { waiting(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }));
    if (url === issuer + "/api/accounts/oauth/token") return Response.json(tokens);
    if (url === issuer + "/.well-known/jwks.json") return Response.json({ keys: jwks });
    throw new Error("Unexpected request");
  });
  function prepare(attempt: Attempt, claims = {}, header = {}, fields = {}, keys: object[] = [key]) {
    const now = Math.floor(Date.now() / 1000);
    const nonce = new URL(attempt.url).searchParams.get("nonce");
    const payload = {
      iss: issuer, sub: "raw-user-identity", aud: [client], email: "private@example.test",
      iat: now, exp: now + 3600, nonce, ...claims,
    };
    const input = encode({ kid: key.kid, alg: "RS256", ...header }) + "." + encode(payload);
    const signature = sign("RSA-SHA256", Buffer.from(input), keypair.privateKey);
    tokens = {
      access_token: "offline-access", refresh_token: "offline-refresh", expires_in: 3600,
      id_token: input + "." + signature.toString("base64url"), token_type: "Bearer", scope: scopes,
      ...fields,
    };
    jwks = keys;
    return callback(attempt);
  }
  return { prepare, calls, pending, cancelled: () => cancelled };
}

test("closed sessions cannot start or replay an authorization exchange", async t => {
  const { prepare, calls } = fixture(t);
  const controller = new AbortController();
  const a = await beginAuthorization(redirect, "new", controller.signal);
  const params = prepare(a);
  controller.abort(Error("private reason"));
  await assert.rejects(beginAuthorization(redirect, "new", controller.signal), { message: "ChatGPT authorization failed." });
  await assert.rejects(a.complete(params), { message: "ChatGPT authorization failed." });
  await assert.rejects(a.complete(params));
  assert.equal(calls.length, 0);
  assert.equal(await hasRegistration(), false);
});

for (const [n, name] of ["token exchange", "JWKS lookup"].entries()) {
  test("closing during the " + name + " cancels the response stream without saving a registration",
    { timeout: 3000 }, async t => {
      const { prepare, calls, pending, cancelled } = fixture(t, n + 1);
      const controller = new AbortController();
      const a = await beginAuthorization(redirect, "new", controller.signal);
      const outcome = assert.rejects(a.complete(prepare(a)), { message: "ChatGPT authorization failed." });
      await pending;
      const signal = calls[n].init.signal;
      assert.ok(signal && !signal.aborted);
      controller.abort(Error("private reason"));
      await outcome;
      assert.ok(signal.aborted && cancelled());
      assert.equal(calls.length, n + 1);
      assert.equal(await hasRegistration(), false);
      assert.deepEqual(await readdir(dir), ["openai-host.json"]);
    });
}

test("registers using PKCE and remembers only the verified registration and stable host", async t => {
  const { prepare, calls } = fixture(t);
  assert.equal(await hasRegistration(), false);
  const first = await beginAuthorization(redirect, "new");
  const url = new URL(first.url);
  assert.equal(url.origin + url.pathname, issuer + "/api/accounts/authorize");
  const q = url.searchParams;
  assert.equal(q.get("client_id"), "dynamic_agent_client");
  assert.equal(q.get("agent_name_hint"), "PRISMATIK");
  assert.equal(q.get("scope"), scopes);
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("resource"), "https://api.openai.com/v1");
  assert.equal(q.get("redirect_uri"), redirect);
  assert.match(q.get("ext_agent_host_id")!, /^urn:uuid:.{36}$/);
  assert.equal(calls.length, 0);
  const params = prepare(first);
  const now = Date.now();
  const result = await first.complete(params);
  assert.deepEqual(Object.keys(result).sort(), ["accessToken", "expiresAt"]);
  assert.equal(result.accessToken, "offline-access");
  assert.ok(result.expiresAt >= now + 3_600_000 && result.expiresAt <= Date.now() + 3_600_000);
  await assert.rejects(first.complete(params));
  assert.deepEqual(calls.map(c => c.init.method), ["POST", "GET"]);
  assert.ok(calls.every(c => c.init.redirect === "error" && c.init.signal instanceof AbortSignal));
  const form = calls[0].init.body as URLSearchParams;
  assert.equal(form.get("client_id"), client);
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("resource"), q.get("resource"));
  assert.equal(form.get("redirect_uri"), redirect);
  assert.equal(createHash("sha256").update(form.get("code_verifier")!).digest("base64url"), q.get("code_challenge"));
  assert.equal(await hasRegistration(), true);
  const files = await readdir(dir);
  assert.deepEqual(files.sort(), ["openai-host.json", "openai-registration.json"]);
  for (const file of files) {
    const path = join(dir, file);
    const content = await readFile(path, "utf8");
    assert.doesNotMatch(content, /offline-|raw-user-identity|private@example|token|email/i);
    if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o077, 0);
  }
  const again = await beginAuthorization(redirect.replace("1455", "54321"), "returning");
  const q2 = new URL(again.url).searchParams;
  assert.equal(q2.get("client_id"), client);
  assert.equal(q2.get("ext_agent_host_id"), q.get("ext_agent_host_id"));
  assert.equal(q2.has("agent_name_hint"), false);
  for (const k of ["state", "nonce", "code_challenge"]) assert.notEqual(q2.get(k), q.get(k));
  const second = prepare(again);
  second.delete("client_id");
  await again.complete(second);
  const pending = await beginAuthorization(redirect, "returning");
  await forgetRegistration();
  await assert.rejects(pending.complete(prepare(pending)));
  assert.equal(await hasRegistration(), false);
  await assert.rejects(beginAuthorization(redirect, "returning"));
  assert.equal(new URL((await beginAuthorization(redirect, "new")).url).searchParams.get("ext_agent_host_id"),
    q.get("ext_agent_host_id"));
});

test("rejects unsafe redirects, ambiguous callbacks, declined consent and offline attempts before exchange", async t => {
  const { calls } = fixture(t);
  for (const bad of ["http://localhost:1455/auth/callback", redirect + "?next=url", redirect + "#fragment",
    redirect.replace("1455", "65536"), redirect.replace("127.0.0.1", "user@127.0.0.1"), "https://example.org/"]) {
    await assert.rejects(beginAuthorization(bad, "new"));
  }
  for (const edit of [
    (q: URLSearchParams) => q.set("state", "wrong"),
    (q: URLSearchParams) => q.append("state", "again"),
    (q: URLSearchParams) => q.append("code", "again"),
    (q: URLSearchParams) => q.delete("client_id"),
    (q: URLSearchParams) => q.set("client_id", "dynamic_agent_client"),
    (q: URLSearchParams) => q.set("iss", "https://example.org"),
    (q: URLSearchParams) => q.set("error", "access_denied"),
  ]) {
    const a = await beginAuthorization(redirect, "new");
    const p = callback(a);
    edit(p);
    await assert.rejects(a.complete(p));
  }
  const a = await beginAuthorization(redirect, "new");
  process.env.PRISMATIK_OFFLINE = "1";
  await assert.rejects(beginAuthorization(redirect, "new"));
  await assert.rejects(a.complete(callback(a)));
  assert.equal(calls.length, 0);
});

test("rejects invalid or forged identities, unsafe signing keys and missing plan permission", async t => {
  const { prepare } = fixture(t);
  const future = Math.floor(Date.now() / 1000) + 60;
  for (const [claims, header, fields, keys] of [
    [{ iss: "https://example.org" }], [{ nonce: "other" }], [{ sub: "" }], [{ aud: "unrelated" }],
    [{ aud: [client, "other"] }], [{ azp: "other" }], [{ exp: 0 }], [{ exp: undefined }],
    [{ iat: future }], [{ nbf: future }], [{ at_hash: "wrong" }], [{ sid: "" }],
    [{}, { alg: "none" }], [{}, { jku: "https://example.org" }], [{}, { kid: "unknown" }],
    [{}, {}, { scope: "openid resource.invoke" }], [{}, {}, { token_type: "Other" }],
    [{}, {}, { expires_in: -1 }], [{}, {}, { id_token: "a.b.c" }],
    [{}, {}, {}, [key, key]], [{}, {}, {}, [{ ...key, use: "enc" }]],
    [{}, {}, {}, [{ ...key, n: Buffer.alloc(256, 255).toString("base64url") }]],
  ] as [object, object?, object?, object[]?][]) {
    const attempt = await beginAuthorization(redirect, "new");
    const params = prepare(attempt, claims, header, fields, keys);
    params.set("scope", scopes);
    await assert.rejects(attempt.complete(params), { message: "ChatGPT authorization failed." });
    assert.equal(await hasRegistration(), false);
  }
});

test("never switches the remembered registration on a client or subject mismatch", async t => {
  const { prepare, calls } = fixture(t);
  const a = await beginAuthorization(redirect, "new");
  await a.complete(prepare(a));
  const b = await beginAuthorization(redirect, "returning");
  const wrongClient = prepare(b);
  wrongClient.set("client_id", "another");
  await assert.rejects(b.complete(wrongClient));
  assert.equal(calls.length, 2);
  const c = await beginAuthorization(redirect, "returning");
  await assert.rejects(c.complete(prepare(c, { sub: "another" })));
  const d = await beginAuthorization(redirect, "returning");
  await d.complete(prepare(d));
});

test("bounds responses and suppresses provider diagnostics", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("private-error".repeat(100_000)));
  const a = await beginAuthorization(redirect, "new");
  await assert.rejects(a.complete(callback(a)), { message: "ChatGPT authorization failed." });
  assert.equal(await hasRegistration(), false);
});
