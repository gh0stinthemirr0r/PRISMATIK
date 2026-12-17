import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { connect } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import { instruments, intervals } from "./src/lib/markets.ts";
import { krakenExecutable,krakenReviews,krakenStatus } from "./kraken-review.ts";
import {readCatalog,readWatchQuotes,validSymbol,validSymbols} from "./src/lib/watchWire.ts";
import type { Market } from "./src/lib/markets.ts";
import {retireReader, terminalBinary} from "./terminal-binary.ts";
import {sessions} from "./terminal-session.ts";

type Issue = {error: string};
type Result = Record<string, unknown> | Issue;
const unavailable = {error:"unavailable"};
const credentials = {error:"credentials"};

function decode(line: string): Result {
  try {
    const value = JSON.parse(line);
    if (value?.provider && Array.isArray(value.evidence)) return value;
    const message = String(value?.error ?? "");
    if (/directory required/i.test(message)) return {error:"catalog"};
    if (/policy/i.test(message)) return {error:"policy"};
    if (/offline/i.test(message)) return {error:"offline"};
    if (/budget|limit|busy/i.test(message)) return {error:"busy"};
    if (/rejected the API/i.test(message)) return {error:"denied"};
    if (/denied IEX/i.test(message)) return {error:"entitlement"};
    if (/configure.*key|session|credential/i.test(message)) return credentials;
    if (/invalid|stale|no IEX/i.test(message)) return {error:"data"};
  } catch { /* Never relay arbitrary errors, stderr, or partial payloads. */ }
  return unavailable;
}

// One long-lived ingest process keeps the provider's GCRA state across polls.
// Do not pass Vite's environment or another provider's credentials to the child.
type Job={asset:string;interval:number}|{action:"watch";symbols:string[]}|{action:"discover";symbol?:string};
class Kraken {
  policy?:string;
  child?: ChildProcessWithoutNullStreams;
  pending?: (result: Result) => void;
  close(graceful = false) {
    const child = this.child;
    this.child = undefined;
    this.pending?.(unavailable);
    if (graceful && child) retireReader(child);
    else child?.kill();
  }
  request(job:Job,policy:string,store:string): Promise<Result> | Issue {
    if (this.pending) return {error:"busy"};
    if(this.policy!==policy)this.close();
    if (!this.child) {
      if (!policy || !store || !isAbsolute(policy) || !isAbsolute(store)) return {error:"policy"};
      this.policy=policy;
      const child = spawn(krakenExecutable, [], {windowsHide:true, env:{
        SystemRoot:process.env.SystemRoot, PRISMATIK_KRAKEN_POLICY:policy, PRISMATIK_MARKET_STORE:store,
      }});
      this.child = child;
      child.stderr.resume();
      child.on("error", () => {
        if (this.child === child) { this.pending?.({error:"missing"}); this.close(); }
      });
      child.stdin.on("error", () => { if (this.child === child) this.close(); });
      child.on("close", () => { if (this.child === child) this.close(); });
      createInterface({input:child.stdout}).on("line", line => {
        if (this.child === child) {
          const result=decode(line);
          this.pending?.(result);
          if(result.error==="policy")this.close();
        }
      });
    }
    return new Promise(resolveReply => {
      const timeout = setTimeout(() => this.close(), 20_000);
      this.pending = result => {
        clearTimeout(timeout);
        this.pending = undefined;
        resolveReply(result);
      };
      this.child!.stdin.write(JSON.stringify(job) + "\n");
    });
  }
}

// The interactive connector owns the paper credentials. Only a session-specific
// capability crosses this local socket. It never reaches the browser.
async function localSession(): Promise<{port:number;token:string} | null> {
  let session;
  try {
    session = JSON.parse(await readFile(join(homedir(), ".prismatik", "alpaca-session.json"), "utf8"));
  } catch { return null; }
  const port = session?.port, token = session?.token;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
    return null;
  return {port,token};
}

async function alpaca(job:Job,signal?:AbortSignal): Promise<Result> {
  const session = await localSession();
  if (!session) return credentials;
  if(signal?.aborted)return unavailable;
  const {port,token}=session;
  return new Promise(resolveReply => {
    const socket = connect({host:"127.0.0.1", port});
    const finish = (result: Result) => { socket.destroy(); resolveReply(result); };
    const abort=()=>finish(unavailable);
    signal?.addEventListener("abort",abort,{once:true});
    socket.once("close",()=>signal?.removeEventListener("abort",abort));
    socket.setTimeout(20_000, () => finish(unavailable));
    socket.on("error", () => finish(credentials));
    socket.on("end", () => finish(unavailable));
    socket.on("connect", () => socket.write(JSON.stringify({token,...job}) + "\n"));
    let reply = "";
    socket.setEncoding("utf8");
    socket.on("data", part => {
      reply += part;
      if (reply.length > 1024 * 1024) finish(unavailable);
      else if (reply.includes("\n")) finish(decode(reply));
    });
  });
}

type Observer=(tab:string, symbol:string, interval:number, result:unknown, scan:boolean)=>void;
export function watchJob(path:string):{market:Market;job:Extract<Job,{action:string}>}|undefined{
  if(path==="/__watch/crypto/catalog")return {market:"crypto",job:{action:"discover"}};
  const stock=/^\/__watch\/stocks\/catalog\/([A-Z.]{1,7})$/.exec(path);
  if(stock&&validSymbol("stocks",stock[1]))return {market:"stocks",job:{action:"discover",symbol:stock[1]}};
  const quote=/^\/__watch\/(crypto|stocks)\/quotes\/([A-Z0-9.,]{1,259})$/.exec(path);
  if(!quote)return;
  const market=quote[1] as Market,symbols=quote[2].split(",");
  if(validSymbols(market,symbols))return {market,job:{action:"watch",symbols}};
}
function install(server: ViteDevServer | PreviewServer, observe?:Observer) {
  const kraken = new Kraken();
  const reviews=krakenReviews();
  let reviewing=false;
  let stocksBusy = false;
  const unlisten=sessions.onClose((_,last)=>{if(last)kraken.close(true);});
  async function submit(market:Market,job:Job,signal?:AbortSignal){
    if(market==="stocks"){
      if(stocksBusy)return {error:"busy"};
      stocksBusy=true;
      try{return await alpaca(job,signal);}finally{stocksBusy=false;}
    }
    const config=await reviews.current();
    const status=await krakenStatus(config);
    if(signal?.aborted)return unavailable;
    if(!config.store||!config.policy||status.state!=="configured"){
      kraken.close();return {error:"policy"};
    }
    if(!status.built)return {error:"missing"};
    return kraken.request(job,config.policy,config.store);
  }
  server.httpServer?.once("close", () => {unlisten();kraken.close(true);});
  const handler: Connect.NextHandleFunction = async (req, res, next) => {
    if (!req.url?.startsWith("/__market/")&&!req.url?.startsWith("/__watch/")) return next();
    res.setHeader("Content-Type","application/json");
    res.setHeader("Cache-Control","no-store");
    const end = (status: number, result: Result) => {
      res.statusCode = status;
      res.end(JSON.stringify(result));
    };
    const host = "127.0.0.1:" + req.socket.localPort;
    if (req.method !== "POST" || req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== host ||
        req.headers.origin !== "http://" + host || req.headers["x-prismatik-desk"] !== "1" ||
        req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) {
      return end(403,unavailable);
    }
    const tab=req.headers["x-prismatik-tab"];
    const trusted=typeof tab==="string"&&/^[a-f0-9]{64}$/.test(tab);
    if(req.url==="/__market/setup/kraken"){
      const action=req.headers["x-prismatik-kraken"];
      try{
        if(action===undefined)return end(200,await krakenStatus(await reviews.current()));
        const revision=req.headers["x-prismatik-revision"];
        if(!trusted||reviewing||typeof revision!=="string"||!/^(0|\d{13,15})$/.test(revision))return end(403,unavailable);
        if(action!=="revoke"&&action!=="approved-24h"&&action!=="approved-standing")return end(400,unavailable);
        reviewing=true;
        try{
          const status=action==="revoke"?await reviews.revoke(Number(revision)):
            await reviews.approve(action==="approved-24h"?24:"standing",Number(revision));
          kraken.close();
          return end(200,status);
        }finally{reviewing=false;}
      }catch{return end(409,{error:"policy"});}
    }
    if (process.env.PRISMATIK_OFFLINE !== undefined && process.env.PRISMATIK_OFFLINE !== "0")
      return end(503,{error:"offline"});
    const signal=trusted?sessions.touch(tab):undefined;
    if(trusted&&!signal)return end(403,unavailable);
    if(req.url.startsWith("/__watch/")){
      if(!trusted)return end(403,unavailable);
      const watched=watchJob(req.url);
      if(!watched)return end(400,{error:"data"});
      const {market,job}=watched;
      try{
        const result=await submit(market,job,signal);
        if("error" in result)return end(result.error==="busy"?429:503,result);
        const ok=job.action==="discover"?readCatalog(result,market,Date.now(),job.symbol):
          readWatchQuotes(result,market,job.symbols,Date.now());
        return ok?end(200,result):end(503,{error:"data"});
      }catch{return end(503,unavailable);}
    }
    if (req.url === "/__market/setup/alpaca") {
      // Presence alone is not proof of a working provider connection.
      const executable = terminalBinary("alpaca_desk");
      const built = await stat(executable).then(info => info.isFile(), () => false);
      return end(200,{built, session:!!(await localSession())});
    }
    const [,market,asset,period] = /^\/__market\/(stocks|crypto)\/([A-Z]{2,5})\/(1|5|15|60)$/.exec(req.url) ?? [];
    const interval = Number(period);
    if (!intervals.includes(interval) || !instruments.some(i => i.market === market && i.symbol === asset))
      return end(400,unavailable);
    const scan=req.headers["x-prismatik-scan"];
    if(scan!==undefined && scan!==asset)return end(400,unavailable);
    const publish=(result:unknown)=>{
      if (typeof tab==="string" && !res.destroyed) observe?.(tab,asset,interval,result,scan!==undefined);
    };
    try {
      const result = await submit(market as Market,{asset,interval},signal);
      publish(result);
      return end("error" in result ? 503 : 200, result);
    } catch { publish(null);return end(503,unavailable); }
  };
  server.middlewares.use(handler);
}

export function marketBridge(observe?:Observer): Plugin {
  return {name:"prismatik-local-market", configureServer:s=>install(s,observe), configurePreviewServer:s=>install(s,observe)};
}
