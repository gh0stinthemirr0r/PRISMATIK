import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {terminalBinary} from "./terminal-binary.ts";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import type {Archive} from "./src/lib/newsHistory.ts";
import { newsIds } from "./src/lib/context.ts";

const directory = join(homedir(), ".prismatik", "news");
const binary = terminalBinary("context_desk");
const sources = new Set<string>([...newsIds, ...newsIds.map(id => id + "-tone")]);
const terminal = new Set(["policy", "denied", "credentials", "storage", "stopped", "expired"]);
const states = new Set([...terminal, "waiting", "requesting", "ok", "timeout", "network",
  "upstream", "busy", "data", "unavailable"]);
const interval = 900_000;
const day = 86_400_000;
const maxBytes = 8 * 1024 * 1024;
const genesis = "0".repeat(64);
const empty = { records: [], count: 0, head: genesis, root: genesis };

function invalid(): never { throw new Error("News history unavailable"); }
function exact<K extends string>(value: unknown, ...keys: K[]): value is Record<K, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function integer(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function hash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

// Only an absent directory/file represents an unconfigured collector. Broken
// links, inaccessible paths and invalid state must never enable a second probe.
async function exists(path: string, file = false) {
  try {
    const entry = await lstat(path);
    if (file ? !entry.isFile() : !entry.isDirectory()) invalid();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    invalid();
  }
}

async function readStatus(dir: string, clock: () => number) {
  if (!isAbsolute(dir) || /^[\\/]{2}|[\x00-\x1f]/.test(dir)) invalid();
  if (!await exists(dirname(dir)) || !await exists(dir)) return null;
  const path = join(dir, "status.json");
  if (!await exists(path, true)) return null;
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const meta = await file.stat();
    if (!meta.isFile() || !meta.size || meta.size > 4096) invalid();
    const raw = Buffer.alloc(meta.size + 1);
    if ((await file.read(raw)).bytesRead !== meta.size) invalid();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw.subarray(0, meta.size));
    // The scheduler emits ten scalar fields. None can contain a colon.
    // Count before JSON.parse so duplicate keys cannot shadow a running state.
    if (text.split(":").length !== 11) invalid();
    const value: unknown = JSON.parse(text);
    if (!exact(value, "start", "until", "attempts", "successes", "failures",
      "source", "last", "next", "status", "heartbeat")) invalid();
    const { start, until, attempts, successes, failures, source, last, next, status, heartbeat } = value;
    if (!integer(start) || !start || !integer(until) || until - start !== day ||
        !integer(heartbeat) || heartbeat < start || heartbeat > clock() ||
        !integer(attempts) || !integer(successes) || !integer(failures) ||
        successes > attempts || failures > attempts - successes ||
        !integer(last) || (attempts ? last < start || last > heartbeat : last !== 0) ||
        !integer(next) || next < Math.max(start, last) ||
        typeof source !== "string" || !sources.has(source) ||
        typeof status !== "string" || !states.has(status)) invalid();
    return { start, until, attempts, successes, failures, source, last, next, status, heartbeat };
  } finally {
    await file.close();
  }
}

// This check bypasses the display cache. A stale heartbeat alone never
// authorizes manual probes while the scheduler can still resume its grant.
export async function collectorUntil(now?: number, dir = directory): Promise<number> {
  try {
    const clock = () => now ?? Date.now();
    const status = await readStatus(dir, clock);
    if (!status) return 0;
    const until = Math.max(status.next, terminal.has(status.status) ? 0 : status.until);
    return until > clock() ? until : 0;
  } catch { return invalid(); }
}

// Rust authenticates the chain and computes the Merkle root over all batches.
// Relay only the bounded, ordered numeric window accepted by the archive.
function archive(bytes: Buffer, now: number) {
  if (bytes.length > maxBytes) invalid();
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!exact(value, "records", "count", "head", "root")) invalid();
  const { records, count, head, root } = value;
  if (!integer(count) || count > 100_000 || !hash(head) || !hash(root) ||
      (count === 0) !== (head === genesis) || (count === 0) !== (root === genesis) ||
      !Array.isArray(records) || records.length !== Math.min(count, 512)) invalid();
  let observed = 0;
  for (const row of records) {
    if (!exact(row, "id", "observedAt", "hash", "bins") ||
        typeof row.id !== "string" || !sources.has(row.id) || !hash(row.hash) ||
        !integer(row.observedAt) || row.observedAt <= observed || row.observedAt > now ||
        !Array.isArray(row.bins) || !row.bins.length || row.bins.length > 96) invalid();
    observed = row.observedAt;
    const tone = row.id.endsWith("-tone");
    let last = 0;
    for (const bin of row.bins) {
      if (tone ? !exact(bin, "at", "value") : !exact(bin, "at", "value", "total")) invalid();
      const { at, value: n, total } = bin;
      if (!integer(at) || at <= last || at % interval || at > observed - interval ||
          observed - at > day + 2 * interval || !Number.isFinite(n) ||
          (tone ? Math.abs(n) > 100 : !integer(total) || !total || !integer(n) || n > total)) invalid();
      last = at;
    }
  }
  return { records, count, head, root };
}

type Runtime = {
  dir: string;
  observe?: (tab:string,data:Archive|null)=>void;
  clock: () => number;
  run: (path: string, args: string[], options: {
    env: NodeJS.ProcessEnv; maxBuffer: number; timeout: number; windowsHide: boolean;
  }) => Promise<Buffer>;
};

async function history({ dir, run, clock }: Runtime) {
  const status = await readStatus(dir, clock);
  const store = join(dir, "batches");
  if (!await exists(store)) return { status, ...empty };
  const raw = await run(binary, ["--history"], {
    env: { SystemRoot: process.env.SystemRoot, PRISMATIK_NEWS_STORE: store },
    maxBuffer: maxBytes, timeout: 12_000, windowsHide: true,
  });
  return { status, ...archive(raw, clock()) };
}

function install(server: ViteDevServer | PreviewServer, runtime: Runtime) {
  let pending: Promise<string> | undefined;
  let cache: { at: number; body: string } | undefined;
  function read() {
    const now = runtime.clock();
    if (cache && cache.at <= now && now - cache.at < 5000) return cache.body;
    return pending ??= history(runtime).then(result => {
      const body = JSON.stringify(result);
      cache = { at: runtime.clock(), body };
      return body;
    }).finally(() => { pending = undefined; });
  }
  const handle: Connect.NextHandleFunction = async (req, res, next) => {
    if (!req.url?.startsWith("/__news/")) return next();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const send = (status: number, body: string) => {
      if (res.destroyed) return;
      res.statusCode = status;
      res.end(body);
    };
    const host = "127.0.0.1:" + req.socket.localPort;
    const tab = req.headers["x-prismatik-tab"];
    if (req.method !== "POST" || req.socket.remoteAddress !== "127.0.0.1" ||
        req.headers.host !== host || req.headers.origin !== "http://" + host ||
        req.headers["x-prismatik-desk"] !== "1" || typeof tab !== "string" || !/^[a-f0-9]{64}$/.test(tab) ||
        req.headers["transfer-encoding"] !== undefined || (req.headers["content-length"] ?? "0") !== "0") {
      return send(403, '{"error":"denied"}');
    }
    if(req.url==="/__news/stop"){
      // The sole control is a stop marker for an exact, already active
      // grant. No arbitrary file path, provider request or renewal.
      try{
        const status=await readStatus(runtime.dir,runtime.clock);
        if(!status||terminal.has(status.status)||runtime.clock()>=status.until||
             req.headers["x-prismatik-session"]!==String(status.start))return send(409,'{"error":"session"}');
        const file=await open(join(runtime.dir,"stop-"+status.start),"wx",0o600);
        await file.close();
        cache=undefined;
        return send(202,'{"stopping":true}');
      }catch(e){
        if((e as NodeJS.ErrnoException)?.code==="EEXIST")return send(202,'{"stopping":true}');
        return send(503,'{"error":"unavailable"}');
      }
    }
    if (req.url !== "/__news/history") return send(400, '{"error":"denied"}');
    try {
      const result=await read();
      runtime.observe?.(tab,JSON.parse(result) as Archive);
      return send(200,result);
    } catch {
      runtime.observe?.(tab,null);
      return send(503, '{"error":"unavailable"}');
    }
  };
  server.middlewares.use(handle);
}

export function newsBridge(overrides: Partial<Runtime> = {}): Plugin {
  const runtime: Runtime = {
    dir: directory,
    clock: Date.now,
    run: (path, args, options) => new Promise((resolve, reject) => {
      execFile(path, args, { ...options, encoding: "buffer" }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    }),
    ...overrides,
  };
  return {
    name: "prismatik-local-news",
    configureServer: server => install(server, runtime),
    configurePreviewServer: server => install(server, runtime),
  };
}
