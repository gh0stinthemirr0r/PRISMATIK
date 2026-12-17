import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { collectorUntil } from "./news-bridge.ts";
import { sessions } from "./terminal-session.ts";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {retireReader, terminalBinary} from "./terminal-binary.ts";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import {
  contextCooldown, contextProviders, contextSchema, isContextProvider, isNews, readContext, type ContextProvider, type ContextReading,
} from "./src/lib/context.ts";

const failures = ["policy", "credentials", "data", "busy", "unavailable", "denied", "timeout", "network", "upstream"] as const;
type Issue = { error: typeof failures[number] | "offline" | "cooldown";retryAfter?:number };
type Result = ContextReading | Issue;
const unavailable: Issue = { error: "unavailable" };
const invalid: Issue = { error: "data" };
const cooldown = 60_000;
const newsBackoff = 5 * cooldown;
type Budget = { next: number; running: boolean };
const binary = terminalBinary("context_desk");

type Runtime = {
  env: NodeJS.ProcessEnv;
  observe?: (tab:string,id:string,reading?:ContextReading)=>void;
  built: () => Promise<boolean>;
  clock: () => number;
  reservedUntil: (now:number) => Promise<number>;
  elapsed: () => number;
  timeout: number;
  launch: (executable: string, env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams;
};

function local(path: string | undefined): path is string {
  return !!path && isAbsolute(path) && !/^[\\/]{2}|[\x00-\x1f]/.test(path) &&
    (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(path));
}

function settings(id: ContextProvider, env: NodeJS.ProcessEnv) {
  const prefix = "PRISMATIK_" + id.toUpperCase().replaceAll("-", "_");
  const policy = env[prefix + "_POLICY"];
  const key = env[prefix + "_KEY"];
  const store = env.PRISMATIK_MARKET_STORE;
  const keyed = contextSchema[id].keyed;
  const readiness = { policy: local(policy), credentials: !keyed || !!key?.trim() };
  const isolated: NodeJS.ProcessEnv = {
    SystemRoot: env.SystemRoot,
    PRISMATIK_MARKET_STORE: store,
    PRISMATIK_OFFLINE: "0",
    [prefix + "_POLICY"]: policy,
  };
  if (keyed) isolated[prefix + "_KEY"] = key;
  return { readiness, isolated };
}

function decode(line: string, provider: ContextProvider, started: number, now: number): Result {
  try {
    const body: unknown = JSON.parse(line);
    if(isNews(provider)&&body&&typeof body==="object"&&"error" in body&&"retryAfter" in body&&
        (body.error==="busy"||body.error==="upstream")&&Object.keys(body).length===2&&
        typeof body.retryAfter==="number"&&Number.isSafeInteger(body.retryAfter)&&body.retryAfter>=0&&body.retryAfter<=86400){
      return {error:body.error,retryAfter:body.retryAfter};
    }
    if (body && typeof body === "object" && "error" in body && Object.keys(body).length === 1) {
      const code = failures.find(value => value === body.error);
      return code ? { error: code } : unavailable;
    }
    const reading = readContext(body, provider, now);
    return reading && reading.observedAt >= started ? reading : invalid;
  } catch { return invalid; }
}

// A single fixed-provider process keeps its Rust governor across requests.
// Coalesce concurrent checks across tabs. Never queue retries or reuse a reading.
class Worker {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { result: Promise<Result>; finish: (value: Result) => void; started: number; tabs: Set<string> };
  private buffer = "";
  private fingerprint = "";
  private budget: Budget;

  constructor(budget: Budget = { next: 0, running: false }) {
    this.budget = budget;
  }

  stop(result: Issue = unavailable, graceful = false) {
    const child = this.child;
    this.child = undefined;
    this.buffer = "";
    this.pending?.finish(result);
    if (graceful && child) retireReader(child);
    else child?.kill();
  }

  release(tab: string) {
    // A coalesced request still belongs to its remaining readers.
    if (this.pending?.tabs.delete(tab) && !this.pending.tabs.size) this.stop();
  }

  private open(runtime: Runtime, id: ContextProvider, env: NodeJS.ProcessEnv) {
    const child = runtime.launch(binary, env);
    this.child = child;
    const stop = () => { if (this.child === child) this.stop(); };
    child.on("error", stop);
    child.on("close", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stderr.on("error", stop);
    child.stderr.resume();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (this.child !== child) return;
      if (!this.pending || this.buffer.length + chunk.length > 4096) return this.stop(invalid);
      this.buffer += chunk;
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      if (newline !== this.buffer.length - 1) return this.stop(invalid);
      const reply = decode(this.buffer, id, this.pending.started, runtime.clock());
      this.buffer = "";
      if (reply === invalid) return this.stop(invalid);
      this.pending.finish(reply);
    });
    return child;
  }

  request(runtime: Runtime, id: ContextProvider, env: NodeJS.ProcessEnv, tab: string): Promise<Result> | Issue {
    const fingerprint = createHash("sha256").update(JSON.stringify(env)).digest("hex");
    if (this.child && fingerprint !== this.fingerprint) this.stop();
    if (this.pending) {
      this.pending.tabs.add(tab);
      return this.pending.result;
    }
    const stamp = runtime.elapsed();
    if (this.budget.running || stamp < this.budget.next) return { error: isNews(id) ? "cooldown" : "busy" };
    this.budget.next = stamp + contextCooldown(id);
    this.fingerprint = fingerprint;
    const started = runtime.clock();
    try {
      const child = this.child ?? this.open(runtime, id, env);
      let complete!: (result: Result) => void;
      const result = new Promise<Result>(resolve => { complete = resolve; });
      const timer = setTimeout(() => this.stop(), runtime.timeout).unref();
      const finish = (reply: Result) => {
        clearTimeout(timer);
        this.pending = undefined;
        this.budget.running = false;
        if (isNews(id) && "error" in reply) {
          this.budget.next = Math.max(this.budget.next,runtime.elapsed()+Math.max(
            reply.error==="busy"?newsBackoff:0,(reply.retryAfter??0)*1000));
        }
        complete(reply);
      };
      this.pending = { result, started, finish, tabs: new Set([tab]) };
      this.budget.running = true;
      child.stdin.write(JSON.stringify({ provider: id }) + "\n");
      return result;
    } catch {
      this.stop();
      return unavailable;
    }
  }
}

function install(server: ViteDevServer | PreviewServer, runtime: Runtime) {
  // Each topic has a separate policy, child and response channel. All tabs
  // and topics on this server draw on one budget for the GDELT origin.
  const newsBudget: Budget = { next: 0, running: false };
  const workers = new Map(contextProviders.map(id => [id, new Worker(isNews(id) ? newsBudget : undefined)]));
  const offline = () => runtime.env.PRISMATIK_OFFLINE !== undefined && runtime.env.PRISMATIK_OFFLINE !== "0";
  const close = () => { for (const worker of workers.values()) worker.stop(unavailable, true); };
  const release = sessions.onClose((tab, last) => {
    if (last) close();
    else for (const worker of workers.values()) worker.release(tab);
  });
  server.httpServer?.once("close", () => { release(); close(); });
  const handle: Connect.NextHandleFunction = async (req, res, next) => {
    if (!req.url?.startsWith("/__context/")) return next();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const send = (status: number, body: unknown) => {
      if (res.destroyed) return;
      res.statusCode = status;
      res.end(JSON.stringify(body));
    };
    const host = "127.0.0.1:" + req.socket.localPort;
    const tab = req.headers["x-prismatik-tab"];
    if (req.method !== "POST" || req.socket.remoteAddress !== "127.0.0.1" ||
        req.headers.host !== host || req.headers.origin !== "http://" + host ||
        req.headers["x-prismatik-desk"] !== "1" || typeof tab !== "string" || !/^[a-f0-9]{64}$/.test(tab) ||
        req.headers["transfer-encoding"] !== undefined || (req.headers["content-length"] ?? "0") !== "0") {
      return send(403, { error: "denied" });
    }
    const id = req.url.slice("/__context/".length);
    if (id !== "status" && !isContextProvider(id)) return send(400, { error: "denied" });
    const presence = sessions.touch(tab);
    if (!presence) return send(403, { error: "denied" });
    try {
      const built = await runtime.built();
      if (res.destroyed) return;
      if (presence.aborted) return send(503, unavailable);
      const store = local(runtime.env.PRISMATIK_MARKET_STORE);
      if (offline()) close();
      if (id === "status") {
        const providers = Object.fromEntries(contextProviders.map(provider =>
          [provider, settings(provider, runtime.env).readiness]));
        return send(200, { built, offline: offline(), store, providers });
      }
      if (offline()) return send(503, { error: "offline" });
      const worker = workers.get(id)!;
      const { readiness, isolated } = settings(id, runtime.env);
      if (!built || !store || !readiness.policy || !readiness.credentials) {
        worker.stop();
        runtime.observe?.(tab,id);
        return send(503, { error: !built ? "unavailable" : !store || !readiness.policy ? "policy" : "credentials" });
      }
      if(isNews(id)&&await runtime.reservedUntil(runtime.clock())>runtime.clock())return send(429,{error:"cooldown"});
      if (presence.aborted || offline()) return send(503, unavailable);
      const reply = await worker.request(runtime, id, isolated, tab);
      if (presence.aborted) return send(503, unavailable);
      if (offline()) return send(503, { error: "offline" });
      runtime.observe?.(tab,id,"error" in reply?undefined:reply);
      if (!("error" in reply)) return send(200, reply);
      return send(reply.error === "busy" || reply.error === "cooldown" ? 429 : 503, reply);
    } catch { return send(503, unavailable); }
  };
  server.middlewares.use(handle);
}

export function contextBridge(overrides: Partial<Runtime> = {}): Plugin {
  const runtime: Runtime = {
    env: process.env, clock: Date.now, reservedUntil:collectorUntil, elapsed: () => performance.now(), timeout: 20_000,
    built: () => stat(binary).then(info => info.isFile(), () => false),
    launch: (path, env) => spawn(path, [], { env, windowsHide: true }),
    ...overrides,
  };
  return {
    name: "prismatik-local-context",
    configureServer: server => install(server, runtime),
    configurePreviewServer: server => install(server, runtime),
  };
}
