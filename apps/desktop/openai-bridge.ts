import { createServer, type Server } from "node:http";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import { beginAuthorization, forgetRegistration, hasRegistration } from "./openai-auth.ts";
import type { PaperRecommend, ScanNews } from "./src/lib/paperAI.ts";
export type { NewsLabel, NewsScan, PaperRecommend, ScanNews } from "./src/lib/paperAI.ts";
import { CoachError, explain, listModels, recommendPaper, scanNews, summarizeVotes, type ModelSession } from "./openai-provider.ts";
import type { AssistantState, AssistantStatus, RuleId } from "./src/lib/lessons.ts";
import { readEffort, type Effort } from "./src/lib/modelChoice.ts";
import { researchNews } from "./openai-news.ts";
import type { WebReport } from "./src/lib/webResearch.ts";
import { sessions as terminal } from "./terminal-session.ts";

type Flow = Awaited<ReturnType<typeof beginAuthorization>>;
type Session = {
  state:AssistantState; abort:AbortController; listener?:Server; flow?:Flow;
  timer?:ReturnType<typeof setTimeout>; account?:ModelSession; running?:boolean; identity:object;
};

function closeCallback(server:Server){
  // close() stops new arrivals. A client already in the token exchange or
  // holding an incomplete HTTP request must release its socket as well.
  server.close();
  server.closeAllConnections();
}

// Never send provider callbacks through Vite, its logs or the static app.
// The random-port server accepts exactly one response with matching state.
async function callback(s:Session) {
  const server=createServer({maxHeaderSize:16384,headersTimeout:10000,requestTimeout:10000},async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Type","text/plain; charset=utf-8");
    res.setHeader("Connection","close");
    const reject=()=>{res.statusCode=400;res.end("Invalid or expired sign-in request.");};
    const host="127.0.0.1:"+req.socket.localPort;
    const flow=s.flow;
    if(!flow || req.method!=="GET" || req.headers.host!==host || req.socket.remoteAddress!=="127.0.0.1" ||
       !req.url?.startsWith("/auth/callback?") || s.abort.signal.aborted)return reject();
    const params=new URLSearchParams(req.url.slice(req.url.indexOf("?")+1));
    if(params.getAll("state").length!==1 || params.get("state")!==flow.state)return reject();
    s.flow=undefined;
    server.close();
    if(params.has("error")){
      s.state="declined";
      res.end("ChatGPT permission was declined. Return to PRISMATIK.");
      return;
    }
    try{
      const token=await flow.complete(params);
      if(s.abort.signal.aborted)return reject();
      const catalog=await listModels(token.accessToken,s.abort.signal);
      if(s.abort.signal.aborted || token.expiresAt<=Date.now())return reject();
      s.account={...token,catalog};
      s.state="connected";
      clearTimeout(s.timer);
      s.timer=setTimeout(()=>stop(s,"expired"),token.expiresAt-Date.now()).unref();
      res.end("Connected to ChatGPT. Close this tab and return to PRISMATIK.");
    }catch{
      if(!s.abort.signal.aborted)s.state="failed";
      res.end("Unable to verify ChatGPT plan access. Return to PRISMATIK to try again.");
    }
  });
  s.listener=server;
  server.maxConnections=8;
  server.setTimeout(40000);
  await new Promise<void>((resolve,reject)=>{
    server.once("error",reject);
    server.once("close",()=>{
      if(s.listener===server)s.listener=undefined;
      reject(new CoachError("expired"));
    });
    server.listen(0,"127.0.0.1",()=>{
      if(s.abort.signal.aborted)closeCallback(server);
      else resolve();
    });
  });
  const address=server.address();
  if(s.abort.signal.aborted){closeCallback(server);throw new CoachError("expired");}
  if(!address || typeof address==="string")throw new CoachError("unavailable");
  return "http://127.0.0.1:"+address.port+"/auth/callback";
}
function stop(s:Session,state:AssistantState="off"){
  clearTimeout(s.timer);
  s.abort.abort();
  if(s.listener)closeCallback(s.listener);
  s.account=undefined;
  s.flow=undefined;
  s.state=state;
}

// A tab nonce is generated in JS memory and never saved. One active sign-in
// transaction at a time, a bounded number of sessions, and no automatic retry.
function connector(server:Server | null | undefined) {
  const sessions=new Map<string,Session>();
  let nextStart=0, nextRequest=0;
  const release=terminal.onClose(tab=>{
    const session=sessions.get(tab);
    if(session)stop(session);
    sessions.delete(tab);
  });
  server?.once("close",()=>{release();for(const s of sessions.values())stop(s);sessions.clear();});
  // One shared request budget per server. This callable is injected directly into
  // the supervised paper workflow. It is never installed as a coach HTTP route.
  async function run<T>(key:string, signal:AbortSignal,
      request:(session:ModelSession, signal:AbortSignal)=>Promise<T>):Promise<T> {
    if(typeof key!=="string" || !/^[a-f0-9]{64}$/.test(key))throw new CoachError("denied");
    if((process.env.PRISMATIK_OFFLINE!==undefined && process.env.PRISMATIK_OFFLINE!=="0") ||
       !(signal instanceof AbortSignal) || signal.aborted)throw new CoachError("unavailable");
    const s=sessions.get(key);
    if(!s?.account || s.state!=="connected")throw new CoachError("expired");
    if(!terminal.touch(key))throw new CoachError("expired");
    if(s.account.expiresAt<=Date.now()){
      stop(s,"expired");
      throw new CoachError("expired");
    }
    if(s.running || Date.now()<nextRequest)throw new CoachError("busy");
    nextRequest=Date.now()+5000;
    s.running=true;
    const combined=AbortSignal.any([signal,s.abort.signal]);
    try {
      const value=await request(s.account,combined);
      if(sessions.get(key)!==s || !s.account || Date.now()>=s.account.expiresAt)throw new CoachError("expired");
      if(combined.aborted)throw new CoachError("unavailable");
      return value;
    } catch(error) {
      if(error instanceof CoachError && error.message==="expired" && s.account)stop(s,"expired");
      throw error instanceof CoachError?error:new CoachError("unavailable");
    } finally {s.running=false;}
  }
  const recommend:PaperRecommend=(key,index,votes,signal,effort)=>
    run(key,signal,(account,combined)=>recommendPaper(account,index,votes,combined,effort));
  const scan:ScanNews=(key,index,labels,votes,signal,effort)=>
    run(key,signal,(account,combined)=>scanNews(account,index,labels,votes,combined,effort));
  function research(key:string,index:number,symbol:string,signal:AbortSignal,effort:Effort="default"):Promise<WebReport>{
    return run(key,signal,(account,combined)=>researchNews(account,index,symbol,combined,effort));
  }
  // Compare by reference only. This object contains no session data and a new
  // sign-in in the same tab cannot inherit a prior paper review.
  function session(key:string):object | undefined {
    if (typeof key!=="string" || !/^[a-f0-9]{64}$/.test(key) ||
        (process.env.PRISMATIK_OFFLINE!==undefined && process.env.PRISMATIK_OFFLINE!=="0")) return;
    const s=sessions.get(key);
    if (!s?.account || s.state!=="connected" || s.abort.signal.aborted) return;
    if (!Number.isSafeInteger(s.account.expiresAt) || s.account.expiresAt<=Date.now()) {
      stop(s,"expired");
      return;
    }
    return s.identity;
  }
  const connected=(key:string)=>session(key)!==undefined;
  const handler:Connect.NextHandleFunction=async(req,res,next)=>{
    if(!req.url?.startsWith("/__coach/"))return next();
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","application/json");
    res.setHeader("X-Content-Type-Options","nosniff");
    const end=(body:unknown,status=200)=>{res.statusCode=status;res.end(JSON.stringify(body));};
    const host="127.0.0.1:"+req.socket.localPort;
    const key=req.headers["x-prismatik-tab"];
    if(req.socket.remoteAddress!=="127.0.0.1" || req.headers.host!==host || req.method!=="POST" ||
       req.headers.origin!=="http://"+host || typeof key!=="string" || !/^[a-f0-9]{64}$/.test(key) ||
       req.headers["transfer-encoding"] || Number(req.headers["content-length"]??0)!==0)
      return end({error:"denied"},403);
    const action=req.url.slice("/__coach/".length);
    if(!terminal.touch(key))return end({error:"expired"},401);
    let s=sessions.get(key);
    if(s?.account && s.account.expiresAt<=Date.now())stop(s,"expired");
    try{
      if(action==="forget"){
        for(const active of sessions.values())stop(active);
        sessions.clear();
        await forgetRegistration();
      }
      if(action==="disconnect" || action==="forget"){
        if(s)stop(s);
        sessions.delete(key);
        s=undefined;
      }
      if(process.env.PRISMATIK_OFFLINE!==undefined && process.env.PRISMATIK_OFFLINE!=="0")
        return end({state:"offline"});
      if(["status","disconnect","forget"].includes(action)){
        const registered=await hasRegistration();
        const catalog=s?.account?.catalog;
        const body:AssistantStatus={state:s?.state??"off",registered,
          models:catalog?.map(m=>m.display_name),expires:s?.account?.expiresAt,
          reasoning:catalog?.some(m=>m.reasoning)?catalog.map(m=>m.reasoning??{levels:[]}):undefined};
        return end(body);
      }
      if(action==="new"||action==="returning"){
        for(const [id,old] of sessions)if(id!==key && !old.account && old.state!=="pending"){stop(old);sessions.delete(id);}
        if(Date.now()<nextStart || s?.account || sessions.size>=8 ||
          [...sessions.values()].some(a=>a.state==="pending"))return end({error:"busy"},429);
        nextStart=Date.now()+2500;
        if(s)stop(s);
        const attempt:Session={state:"pending",abort:new AbortController(),identity:Object.freeze({})};
        sessions.set(key,attempt);
        attempt.timer=setTimeout(()=>stop(attempt,"expired"),600000).unref();
        try {
          const redirect=await callback(attempt);
          const flow=await beginAuthorization(redirect,action,attempt.abort.signal);
          if(attempt.abort.signal.aborted)throw new CoachError("expired");
          attempt.flow=flow;
          return end({state:"pending",url:flow.url});
        }catch{stop(attempt,"failed");return end({error:"unavailable"},503);}
      }
      const match=/^lesson\/(\d{1,3})\/(hold|trend|reversion|breakout)\/([012])$/.exec(action);
      const brief=/^brief\/(\d{1,3})\/([01]{3})$/.exec(action);
      if(!match&&!brief)return end({error:"denied"},400);
      const effort=readEffort(req.headers["x-prismatik-effort"]);
      if(!effort)return end({error:"models"},400);
      if(!s?.account)return end({error:"expired"},401);
      const abort=new AbortController();
      res.once("close",()=>abort.abort());
      const text=await run(key,abort.signal,(account,signal)=>
        brief?summarizeVotes(account,Number(brief[1]),brief[2],signal,effort):
        explain(account,Number(match![1]),match![2] as RuleId,Number(match![3]),signal,effort));
      end({text});
    }catch(error){
      if(error instanceof CoachError && error.message==="busy")return end({error:"busy"},429);
      end({error:error instanceof CoachError?error.message:"unavailable"},503);
    }
  };
  return {handler,recommend,scan,research,connected,session};
}

export function openAIHandler(server:Server | null | undefined):Connect.NextHandleFunction {
  return connector(server).handler;
}

export function createOpenAIBridge(): {
  plugin:Plugin; recommend:PaperRecommend; scan:ScanNews; connected:(tab:string)=>boolean;
  session:(tab:string)=>object|undefined;
  research:(tab:string,index:number,symbol:string,signal:AbortSignal,effort?:Effort)=>Promise<WebReport>;
} {
  let active:ReturnType<typeof connector> | undefined;
  function install(server:ViteDevServer|PreviewServer){
    const http=server.httpServer as Server|null;
    const local=connector(http);
    active=local;
    http?.once("close",()=>{if(active===local)active=undefined;});
    server.middlewares.use(local.handler);
  }
  const plugin:Plugin={name:"prismatik-local-openai",configureServer:install,configurePreviewServer:install};
  const recommend:PaperRecommend=async(...args)=>{
    if(!active)throw new CoachError("unavailable");
    return active.recommend(...args);
  };
  const scan:ScanNews=async(...args)=>{
    if(!active)throw new CoachError("unavailable");
    return active.scan(...args);
  };
  const research:ReturnType<typeof connector>["research"]=async(...args)=>{
    if(!active)throw new CoachError("unavailable");
    return active.research(...args);
  };
  return {plugin,recommend,scan,research,connected:tab=>active?.connected(tab)??false,session:tab=>active?.session(tab)};
}

export function openAIBridge():Plugin {
  return createOpenAIBridge().plugin;
}
