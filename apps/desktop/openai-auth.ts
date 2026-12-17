// Server only. Public-client flow documented at
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
import {
  constants, createHash, createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify,
} from "node:crypto";
import { link, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const bootstrap = "dynamic_agent_client";
const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const hostFile = "openai-host.json";
const profileFile = "openai-registration.json";
const random = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest();
const validClient = (id: unknown): id is string =>
  typeof id === "string" && id !== bootstrap && /^[a-zA-Z0-9_-]{1,256}$/.test(id);
const same = (a: unknown, b: string) => typeof a === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
let revision = 0;

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error("ChatGPT authorization failed.");
}

function online() {
  requireValid(process.env.PRISMATIK_OFFLINE === undefined || process.env.PRISMATIK_OFFLINE === "0");
}

function missing(error: unknown, code = "ENOENT") {
  return (error as NodeJS.ErrnoException)?.code === code;
}

// Windows uses the user's inherited profile ACL. Unix also checks ownership and mode.
async function inspect(path: string, directory = false) {
  const info = await lstat(path);
  requireValid(directory ? info.isDirectory() : info.isFile() && info.size <= 4096);
  if (process.platform !== "win32") {
    requireValid(info.uid === process.getuid?.() && !(info.mode & 0o077));
  }
}

async function localDirectory(create: boolean) {
  const home = homedir();
  requireValid(isAbsolute(home) && !home.startsWith("\\\\"));
  const dir = join(home, ".prismatik");
  if (create) {
    try { await mkdir(dir, { mode: 0o700 }); }
    catch (err) { if (!missing(err, "EEXIST")) throw err; }
  }
  await inspect(dir, true);
  return dir;
}

async function load(dir: string, name: string) {
  const path = join(dir, name);
  try {
    await inspect(path);
    const data = JSON.parse(await readFile(path, "utf8"));
    requireValid(data && typeof data === "object");
    return data as Record<string, unknown>;
  } catch (err) {
    if (missing(err)) return null;
    throw new Error("Cannot read local ChatGPT registration.");
  }
}

async function save(dir: string, name: string, data: object, expectedRevision: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const path = join(dir, name);
  const temp = join(dir, name + "." + randomUUID() + ".tmp");
  await writeFile(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  try {
    signal?.throwIfAborted();
    requireValid(revision === expectedRevision);
    // Concurrent launches must adopt the first host UUID, never replace it.
    if (name === hostFile) {
      try { await link(temp, path); }
      catch (err) { if (!missing(err, "EEXIST")) throw err; }
    } else {
      await rename(temp, path);
    }
  } finally {
    await unlink(temp).catch(err => { if (!missing(err)) throw err; });
  }
}

async function registration(dir: string) {
  const row = await load(dir, profileFile);
  if (!row) return null;
  requireValid(validClient(row.clientId) && typeof row.subjectHash === "string" && /^[a-f0-9]{64}$/.test(row.subjectHash));
  return { clientId: row.clientId, subjectHash: row.subjectHash };
}

export async function hasRegistration(): Promise<boolean> {
  try { return !!await registration(await localDirectory(false)); }
  catch (err) { if (missing(err)) return false; throw err; }
}

/** Forget the local registration only. The opaque host identity survives sign-out. */
export async function forgetRegistration(): Promise<void> {
  revision++;
  try { await unlink(join(await localDirectory(false), profileFile)); }
  catch (err) { if (!missing(err)) throw err; }
}

async function request(path: "/api/accounts/oauth/token" | "/.well-known/jwks.json",
    session: AbortSignal | undefined, form?: URLSearchParams) {
  online();
  session?.throwIfAborted();
  const timeout = AbortSignal.timeout(10_000);
  const signal = session ? AbortSignal.any([session, timeout]) : timeout;
  const response = await fetch(issuer + path, {
    method: form ? "POST" : "GET", body: form, cache: "no-store", credentials: "omit",
    redirect: "error", signal,
  });
  if (signal.aborted || response.status !== 200 || response.redirected || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error("ChatGPT authorization failed.");
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.length;
      requireValid(size <= 1_048_576);
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

function decode(segment: unknown) {
  requireValid(typeof segment === "string" && /^[A-Za-z0-9_-]+$/.test(segment));
  const bytes = Buffer.from(segment, "base64url");
  requireValid(bytes.toString("base64url") === segment);
  return bytes;
}

function parseSegment(segment: string) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decode(segment)));
}

// Only the configured issuer supplies verification keys. See the ID verification
// examples at https://developers.openai.com/siwc/website#6-verify-the-id-token
async function verifiedSubject(idToken: unknown, clientId: string, nonce: string, access: string, signal?: AbortSignal) {
  requireValid(typeof idToken === "string" && idToken.length <= 65_536);
  const parts = idToken.split(".");
  requireValid(parts.length === 3);
  const header = parseSegment(parts[0]);
  requireValid(header.alg === "RS256" && typeof header.kid === "string" && header.kid.trim() &&
    !["jku", "x5u", "jwk", "crit", "b64"].some(k => k in header));
  const { keys } = await request("/.well-known/jwks.json", signal);
  signal?.throwIfAborted();
  requireValid(Array.isArray(keys));
  const matches = keys.filter(key => key?.kid === header.kid);
  const jwk = matches[0];
  requireValid(matches.length === 1 && jwk.kty === "RSA" &&
    (jwk.alg === undefined || jwk.alg === "RS256") && (jwk.use === undefined || jwk.use === "sig") &&
    (jwk.key_ops === undefined || (Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify"))));
  const n = decode(jwk.n), e = decode(jwk.e);
  requireValid(n.length >= 256 && n.length <= 1024 && e.length <= 4);
  const exponent = e.readUIntBE(0, e.length);
  requireValid(exponent >= 3 && exponent <= 2147483647 && exponent % 2 === 1);
  const key = createPublicKey({ format: "jwk", key: { kty: "RSA", n: jwk.n, e: jwk.e } });
  requireValid((key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048 &&
    verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1], "ascii"),
      { key, padding: constants.RSA_PKCS1_PADDING }, decode(parts[2])));

  const claims = parseSegment(parts[1]);
  const now = Date.now() / 1000;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  requireValid(claims.iss === issuer && aud.every((id: unknown) => typeof id === "string") && aud.includes(clientId));
  if (aud.length > 1 || claims.azp !== undefined) requireValid(claims.azp === clientId);
  requireValid(Number.isSafeInteger(claims.iat) && claims.iat <= now + 5 &&
    Number.isSafeInteger(claims.exp) && claims.exp > now - 5 && claims.exp > claims.iat);
  if (claims.nbf !== undefined) requireValid(Number.isSafeInteger(claims.nbf) && claims.nbf <= now + 5);
  if (claims.sid !== undefined) requireValid(typeof claims.sid === "string" && claims.sid.trim());
  if (claims.at_hash !== undefined) requireValid(same(claims.at_hash, digest(access).subarray(0, 16).toString("base64url")));
  requireValid(same(claims.nonce, nonce) && typeof claims.sub === "string" && claims.sub.trim());
  return claims.sub as string;
}

export async function beginAuthorization(redirectUri: string, mode: "new" | "returning", signal?: AbortSignal) {
  online();
  requireValid(!signal?.aborted);
  const callback = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/auth\/callback$/.exec(redirectUri);
  requireValid(callback && Number(callback[1]) >= 1024 && Number(callback[1]) <= 65535);
  requireValid(mode === "new" || mode === "returning");
  const generation = revision;
  const dir = await localDirectory(true);
  const saved = await registration(dir);
  const returning = mode === "returning" ? saved : null;
  requireValid(mode === "new" || returning);
  let host = await load(dir, hostFile);
  if (!host) {
    requireValid(!saved);
    await save(dir, hostFile, { id: "urn:uuid:" + randomUUID(), key: randomBytes(32).toString("hex") }, generation, signal);
    host = await load(dir, hostFile);
  }
  requireValid(!signal?.aborted && host && typeof host.id === "string" &&
    /^urn:uuid:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(host.id) &&
    typeof host.key === "string" && /^[a-f0-9]{64}$/.test(host.key));
  const hmacKey = Buffer.from(host.key, "hex");
  const state = random(), nonce = random(), verifier = random();
  const expires = Date.now() + 10 * 60_000;
  let used = false;
  const query = new URLSearchParams({
    client_id: returning?.clientId ?? bootstrap, ext_agent_host_id: host.id,
    response_type: "code", redirect_uri: redirectUri, scope, resource, state, nonce,
    code_challenge_method: "S256", code_challenge: digest(verifier).toString("base64url"),
  });
  if (!returning) query.set("agent_name_hint", "PRISMATIK");

  async function complete(params: URLSearchParams): Promise<{ accessToken: string; expiresAt: number }> {
    requireValid(!used && generation === revision && Date.now() < expires);
    used = true;
    requireValid(params.getAll("state").length === 1 && same(params.get("state"), state) && !params.has("error"));
    requireValid(params.getAll("code").length === 1 && params.getAll("client_id").length <= 1);
    if (params.has("iss")) requireValid(params.getAll("iss").length === 1 && params.get("iss") === issuer);
    const code = params.get("code");
    const clientId = params.get("client_id") ?? returning?.clientId;
    requireValid(code && /^[!-~]{1,4096}$/.test(code) && validClient(clientId) &&
      (!returning || clientId === returning.clientId));
    try {
      const issued = Date.now();
      const tokens = await request("/api/accounts/oauth/token", signal, new URLSearchParams({
        grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier,
        redirect_uri: redirectUri, resource,
      }));
      const access: unknown = tokens.access_token;
      requireValid(typeof access === "string" && access.length <= 65_536 && /^[A-Za-z0-9._~+/-]+=*$/.test(access));
      requireValid(tokens.token_type?.toLowerCase() === "bearer" &&
        Number.isSafeInteger(tokens.expires_in) && tokens.expires_in > 0);
      const scopes = new Set(tokens.scope.split(" "));
      requireValid(scopes.has("openid") && scopes.has("resource.invoke") && scopes.has("chatgpt.tokens.use.direct"));
      const subject = await verifiedSubject(tokens.id_token, clientId, nonce, access, signal);
      signal?.throwIfAborted();
      const subjectHash = createHmac("sha256", hmacKey)
        .update(JSON.stringify([issuer, clientId, subject])).digest("hex");
      const expiresAt = issued + Math.min(tokens.expires_in, 3600) * 1000;
      requireValid(generation === revision && Date.now() < Math.min(expiresAt, expires));
      if (saved?.clientId === clientId) requireValid(same(saved.subjectHash, subjectHash));
      else await save(dir, profileFile, { clientId, subjectHash }, generation, signal);
      signal?.throwIfAborted();
      // ID and refresh tokens are never persisted or returned to the caller.
      return { accessToken: access, expiresAt };
    } catch {
      // Never include provider responses, token data or exceptions in diagnostics.
      throw new Error("ChatGPT authorization failed.");
    }
  }
  return { url: issuer + "/api/accounts/authorize?" + query, state, complete };
}
