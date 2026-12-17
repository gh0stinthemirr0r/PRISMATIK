import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import {terminalBinary} from "./terminal-binary.ts";
import { isAbsolute, join, resolve } from "node:path";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import { instruments, maxAge, readSnapshot, type Snapshot } from "./src/lib/markets.ts";
import { evaluatePaper, type PaperRule, type PaperSignal } from "./src/lib/paperSignal.ts";
import { paperErrors, votesFor, type PaperProjection, type PaperReceipt, type Proposal } from "./src/lib/paper.ts";
import { scanRequest, type ScanNews } from "./src/lib/paperAI.ts";
import { readEffort } from "./src/lib/modelChoice.ts";
import type { NewsBook } from "./paper-news.ts";
import type { NewsEvidence } from "./src/lib/newsGate.ts";
import { reconcilePerformance } from "./src/lib/paperPerformance.ts";
import { agreement, riskBlock, validLimits } from "./src/lib/scanner.ts";
import { outsideReview } from "./src/lib/scanFeed.ts";
import { encodeRisk, entryRiskBlock, parseRisk, validRiskAccount, type PaperRiskLimits } from "./src/lib/paperRisk.ts";

type Trade = Pick<PaperReceipt,"id"|"symbol"|"side"|"priceMicros"|"observedAt"|"evidence"|"tickerHash"|"barsHash"|
  "budgetCents"|"barEnd"|"expiresAt"|"source"|"rule"|"interval"|"decision"|"scan"|"news"> & {expectedRoot:string};
type Operation = {action:"status"} | {action:"performance"} | {action:"risk";expectedRoot:string;limits:PaperRiskLimits}
  | (Trade & {action:"preview"|"approve"|"decline"});
type Run = (input:Operation)=>Promise<PaperProjection>;
const sha = (value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = /^[0-9a-f]{64}$/;
const error = (code:string)=>new Error(code);
const edits = (op:Operation)=>op.action==="approve"||op.action==="decline"||op.action==="risk";

// This process has no API keys, brokerage transport, or generic command channel.
// The Rust application is the sole writer. A timeout after submission has an
// unknown outcome and must be reconciled from the ledger, never auto-retried.
export const runPaper:Run = (input)=>new Promise((ok,fail)=>{
  const path=process.env.PRISMATIK_PAPER_STORE??join(homedir(),".prismatik","paper");
  if(!isAbsolute(path)||path.startsWith("\\\\")||path.startsWith("//"))return fail(error("store"));
  const binary=terminalBinary("paper_desk");
  const child=spawn(binary,[],{windowsHide:true,env:{SystemRoot:process.env.SystemRoot,PRISMATIK_PAPER_STORE:path}});
  const uncertain=()=>fail(error(edits(input)?"unknown":"unavailable"));
  // Only a requested full replay can exceed the 50-receipt summary. The
  // journal admits up to 100,000 decisions. Retain a hard bound on both calls.
  const replay=input.action==="performance";
  const limit=replay?52*1024*1024:256*1024;
  const timer=setTimeout(()=>{child.kill();uncertain();},replay?60000:10000);
  let reply="";
  child.once("error",(e:NodeJS.ErrnoException)=>{
    clearTimeout(timer);
    if(e.code==="ENOENT")fail(error("missing"));else uncertain();
  });
  child.stderr.resume();
  child.stdin.on("error",uncertain);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data",part=>{
    if(reply.length+part.length>limit){child.kill();uncertain();return;}
    reply+=part;
  });
  child.once("close",code=>{
    clearTimeout(timer);
    try{
      const result=JSON.parse(reply);
      if(typeof result?.error==="string" && Object.hasOwn(paperErrors,result.error))return fail(error(result.error));
      if(code!==0||!key.test(result.root)||!Array.isArray(result.positions)||!Array.isArray(result.history)||
         ![result.cashCents,result.realizedCents,result.feesCents,result.count].every(Number.isSafeInteger)||
         ("id" in input && (result.receipt?.id!==input.id||result.receipt?.symbol!==input.symbol))||
         !validRiskAccount(result))return uncertain();
      ok(result);
    }catch{uncertain();}
  });
  child.stdin.end(JSON.stringify(input)+"\n");
});

type Reviewer={scan:ScanNews;session:(tab:string)=>object|undefined;news:NewsBook};
type Pending = {tab:string;session:object;wire:string;revision:number;token:string; trade:Trade; signal:PaperSignal; invalid?:boolean};
type State = {snapshot?:Snapshot; guard?:Snapshot; ticket?:Pending; timer?:ReturnType<typeof setTimeout>; running?:boolean};
const slot=(tab:string,symbol?:string)=>symbol?tab+"/"+symbol:tab;
export function createPaperBridge(reviewer:Reviewer,run:Run=runPaper,clock=Date.now) {
  const tabs=new Map<string,State>();
  let activeReaders=0;
  let readingPerformance=false;
  async function project(command:Operation) {
    if(activeReaders>=4)throw error("busy");
    activeReaders++;
    try{return await run(command);}finally{activeReaders--;}
  }
  function clear(tab:string){
    const item=tabs.get(tab);
    if(item){clearTimeout(item.timer);item.ticket=undefined;item.snapshot=undefined;tabs.delete(tab);}
  }
  // Only the existing market provider middleware can call observe. Never use a
  // client-supplied price, position, recommendation, fill size, or raw bar.
  function observe(nonce:string,symbol:string,period:number,value:unknown,scan=false){
    if(!key.test(nonce))return;
    const tab=slot(nonce,scan?symbol:undefined);
    const asset=instruments.find(i=>i.symbol===symbol);
    const snapshot=asset && readSnapshot(value,asset,period,clock());
    if(!snapshot){clear(tab);return;}
    if(!tabs.has(tab)&&tabs.size>=128)return;
    const state=tabs.get(tab)??{};
    const previous=state.snapshot;
    if(previous && previous.asset===symbol && previous.interval===period){
      if(snapshot.retrievedAt<previous.retrievedAt ||
        snapshot.evidence[0].observedAt<previous.evidence[0].observedAt)return;
      if(snapshot.retrievedAt===previous.retrievedAt && sha(snapshot)!==sha(previous)){
        clear(tab);return;
      }
    }
    if(state.snapshot && (state.snapshot.asset!==symbol || state.snapshot.interval!==period)){
      state.ticket=undefined;
    }
    state.snapshot=snapshot;
    if(scan){
      // Each symbol gets a separate approval slot. A newer ticker for the
      // venue can still cancel a review on another symbol in this sweep.
      for(const q of snapshot.quotes){
        const other=q.symbol===symbol?state:tabs.get(slot(nonce,q.symbol));
        if(!other||snapshot.evidence[0].observedAt<(other.guard?.evidence[0].observedAt??0))continue;
        other.guard=snapshot;
        if(other.ticket && outsideReview(snapshot,q.symbol,other.ticket.trade.priceMicros,clock())){
          other.ticket.invalid=true;
        }
      }
    }
    if(state.ticket){
      try{valid(state,state.ticket);}catch{state.ticket.invalid=true;}
    }
    clearTimeout(state.timer);
    state.timer=setTimeout(()=>clear(tab),Math.max(0,snapshot.evidence[0].observedAt+maxAge-clock())).unref();
    tabs.set(tab,state);
  }

  function valid(state:State,ticket:Pending){
    const {trade,signal}=ticket;
    const latest=state.snapshot;
    const now=clock();
    if(!latest||now>=trade.expiresAt||latest.asset!==trade.symbol||latest.interval!==trade.interval)throw error("stale");
    if(reviewer.session(ticket.tab)!==ticket.session)throw error("expired");
    if(!trade.news||now<trade.news.reviewedAt||now>=trade.news.validUntil)throw error("newsChanged");
    reviewer.news.check(ticket.tab,trade.symbol,trade.observedAt,ticket.wire,ticket.revision);
    if(ticket.invalid || (state.guard&&outsideReview(state.guard,trade.symbol,trade.priceMicros,now)))throw error("changed");
    const again=evaluatePaper(latest,now,trade.side==="buy"?"flat":"long",trade.rule);
    if(again.status!=="ready" || again.action!==trade.side || again.closeAt!==trade.barEnd ||
       sha(again.rows)!==sha(signal.rows) || Math.abs(again.priceMicros-trade.priceMicros)>trade.priceMicros*.005)
      throw error("changed");
  }
  const handler:Connect.NextHandleFunction=async(req,res,next)=>{
    if(!req.url?.startsWith("/__paper/"))return next();
    res.setHeader("Content-Type","application/json");
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    const end=(body:unknown,code=200)=>{res.statusCode=code;res.end(JSON.stringify(body));};
    const host="127.0.0.1:"+req.socket.localPort;
    const tab=req.headers["x-prismatik-tab"];
    if(req.method!=="POST"||req.socket.remoteAddress!=="127.0.0.1"||req.headers.host!==host||
      req.headers.origin!=="http://"+host||typeof tab!=="string"||!key.test(tab)||
      req.headers["transfer-encoding"]||Number(req.headers["content-length"]??0)!==0)
      return end({error:"denied"},403);
    const action=req.url.slice("/__paper/".length);
    const scanner=req.headers["x-prismatik-scan"];
    if(scanner!==undefined && (typeof scanner!=="string"||!instruments.some(i=>i.symbol===scanner)))
      return end({error:"invalid"},400);
    const state=tabs.get(slot(tab,scanner));
    const controller=new AbortController();
    res.once("close",()=>controller.abort());
    let locked=false;
    try{
      if(action==="feeds"){
        const list=req.headers["x-prismatik-feeds"];
        if(scanner||typeof list!=="string"||list.length>256)throw error("invalid");
        reviewer.news.enable(tab,list==="-"?"":list);
        return end({ok:true});
      }
      if(action==="status")return end(await project({action:"status"}));
      if(action==="risk"){
        // Changing limits is a local ledger action, independent of feed access.
        // It uses the same atomic compare-and-append as a paper approval.
        const expectedRoot=req.headers["x-prismatik-book"];
        const limits=parseRisk(req.headers["x-prismatik-risk"]);
        if(!limits||typeof expectedRoot!=="string"||!key.test(expectedRoot)||scanner||
           req.headers["x-prismatik-review"]!==undefined||req.headers["x-prismatik-limits"]!==undefined)throw error("invalid");
        const saved=await project({action:"risk",expectedRoot,limits});
        if(!validRiskAccount(saved)||encodeRisk(saved.risk.limits)!==encodeRisk(limits))throw error("unknown");
        if(saved.root!==expectedRoot){
          for(const item of tabs.values()){
            if(item.ticket?.trade.expectedRoot===expectedRoot)item.ticket=undefined;
          }
        }
        return end(saved);
      }
      if(action==="performance"){
        // One verified replay at a time, independent of any feed or model session.
        if(readingPerformance)throw error("busy");
        readingPerformance=true;
        try{
          const result=await project({action:"performance"});
          if(!Array.isArray(result.performance)||result.performance.length>100000||
            !reconcilePerformance(result.performance,result))throw error("integrity");
          return end(result);
        }finally{readingPerformance=false;}
      }
      if(action==="discard"){
        if(state?.ticket && state.ticket.token===req.headers["x-prismatik-review"])state.ticket=undefined;
        return end({ok:true});
      }
      if(process.env.PRISMATIK_OFFLINE!==undefined&&process.env.PRISMATIK_OFFLINE!=="0")throw error("offline");
      if(!state?.snapshot)throw error("stale");
      if(state.running)throw error("busy");
      state.running=true;locked=true;
      if(action==="approve"||action==="decline"){
        const ticket=state.ticket;
        if(!ticket||ticket.token!==req.headers["x-prismatik-review"])throw error("pending");
        // Consume before awaiting the writer, even if its result is uncertain.
        state.ticket=undefined;
        if(action==="approve"){
          valid(state,ticket);
          if(req.headers["x-prismatik-news"]!==ticket.wire)throw error("newsChanged");
        }
        if(clock()>=ticket.trade.expiresAt)throw error("stale");
        return end(await project({...ticket.trade,action}));
      }
      const match=/^preview\/([A-Z]{2,5})\/(1|5|15|60)\/(\d{13})\/(0|[1-9]\d{0,6})\/(trend|breakout|reversion|consensus|ai-\d{1,3})$/.exec(action);
      if(!match)throw error("invalid");
      const [,symbol,period,when,amount,method]=match;
      const snapshot=state.snapshot;
      if(snapshot.asset!==symbol||snapshot.interval!==Number(period)||snapshot.retrievedAt!==Number(when))throw error("changed");
      state.ticket=undefined;
      const account=await project({action:"status"});
      if(account.root!==req.headers["x-prismatik-book"])throw error("conflict");
      const position=account.positions.some(p=>p.symbol===symbol)?"long":"flat";
      const budgetCents=Number(amount);
      if(position==="long"?budgetCents!==0:budgetCents<1||budgetCents>1000000)throw error("invalid");
      const encoded=req.headers["x-prismatik-limits"];
      if(!scanner&&encoded!==undefined)throw error("invalid");
      let limits;
      if(scanner){
        if(symbol!==scanner || typeof encoded!=="string" || !/^\d{1,7},\d{1,8},\d{1,2},[1-3]$/.test(encoded))throw error("invalid");
        const [entry,maxCostCents,maxPositions,minVotes]=encoded.split(",").map(Number);
        limits={budgetCents:entry,maxCostCents,maxPositions,minVotes};
        if(!validLimits(limits)||(position==="flat"&&budgetCents!==entry))throw error("risk");
      }
      if(position==="flat" && account.risk){
        const reason=entryRiskBlock(account.risk,budgetCents,account.positions.length);
        if(reason)return end({reason} satisfies Proposal);
      }
      const ai=method.startsWith("ai-");
      const initial=evaluatePaper(snapshot,clock(),position,ai?"consensus":method as PaperRule);
      if(initial.status!=="ready")throw error("stale");
      if(!ai&&initial.action==="wait")return end({reason:initial.reason} satisfies Proposal);
      const votes=ai?votesFor(initial):undefined;
      if(votes&&req.headers["x-prismatik-votes"]!==[votes.trend,votes.breakout,votes.reversion].join(","))throw error("changed");
      if(!ai&&req.headers["x-prismatik-votes"]!==undefined)throw error("invalid");
      const index=req.headers["x-prismatik-model"];
      const effort=readEffort(req.headers["x-prismatik-effort"]);
      if(!effort)throw error("models");
      if(typeof index!=="string"||!/^(0|[1-9]\d{0,2})$/.test(index)||ai&&method!=="ai-"+index||
         req.headers["x-prismatik-share"]!=="reviewed-labels-v1")throw error("news");
      const session=reviewer.session(tab);
      if(!session)throw error("expired");
      const quoteAt=snapshot.evidence[0].observedAt;
      const plan=reviewer.news.check(tab,symbol,quoteAt,req.headers["x-prismatik-news"]);
      const until=Math.min(initial.expiresAt,plan.until);
      const request=scanRequest(plan.labels,votes);
      const timeout=AbortSignal.timeout(Math.max(1,until-clock()));
      const abort=AbortSignal.any([controller.signal,timeout]);
      if(abort.aborted)throw error("stale");
      const review=await reviewer.scan(tab,Number(index),plan.labels,votes,abort,effort);
      const reviewedAt=clock();
      if(abort.aborted||!state.snapshot||reviewedAt>=until||reviewedAt<quoteAt)throw error("stale");
      if(session!==reviewer.session(tab))throw error("expired");
      reviewer.news.check(tab,symbol,quoteAt,plan.wire,plan.revision);
      const digest=(text:string)=>createHash("sha256").update(text).digest("hex");
      const decision=review.decision;
      const acknowledgment="ack="+plan.labels.map(l=>l.id+":"+l.activity).join(",");
      const response=[acknowledgment,review.verdict,review.rationale,...(decision?[decision.choice,decision.rationale]:[])].join("|");
      if(!request.parse(response)||digest(request.prompt)!==review.promptHash||digest(response)!==review.responseHash||
          !/^[a-zA-Z0-9_.:-]{1,100}$/.test(review.model)||decision&&(decision.model!==review.model||
           decision.promptHash!==review.promptHash||decision.responseHash!==review.responseHash))throw error("incomplete");
      if(review.verdict==="hold")return end({reason:review.rationale==="event_risk"?
        "OpenAI held this proposal for event risk. No ticket was created.":
        "OpenAI found insufficient news context. No ticket was created."} satisfies Proposal);
      if(review.verdict!=="clear"||!["mixed_activity","routine_coverage"].includes(review.rationale)||
        ai!==!!decision||decision?.choice==="abstain")throw error("incomplete");
      const news:NewsEvidence={verdict:"clear",rationale:review.rationale as NewsEvidence["rationale"],model:review.model,
        promptHash:review.promptHash,responseHash:review.responseHash,reviewedAt,validUntil:until,
        evidenceHash:sha({version:1,labels:plan.labels,sources:plan.sources}),sources:plan.sources};
      const rule=decision?.choice??method as PaperRule;
      const signal=evaluatePaper(snapshot,clock(),position,rule);
      if(signal.status!=="ready")throw error("stale");
      if(signal.action==="wait")return end({decision,reason:signal.reason} satisfies Proposal);
      if(limits && riskBlock(account,signal,limits,symbol))throw error("risk");
      const scan=limits?{...limits,votes:agreement(signal)}:undefined;
      const [ticker,bars]=snapshot.evidence;
      const evidence=sha({policy:"paper-news-v1",news,...(effort==="default"?{}:{effort}),provider:snapshot.provider,records:snapshot.evidence,decision,
        closeAt:signal.closeAt,rows:signal.rows,position,rule,scan});
      const term={symbol,side:signal.action as "buy"|"sell",priceMicros:signal.priceMicros,budgetCents,
        observedAt:ticker.observedAt,barEnd:signal.closeAt,expiresAt:signal.expiresAt,
        evidence,tickerHash:ticker.hash.toLowerCase(),barsHash:bars.hash.toLowerCase(),expectedRoot:account.root,
        source:decision?"openai" as const:"logic" as const,rule,interval:snapshot.interval,decision,scan,news};
      const trade:Trade={...term,id:sha(term)};
      const ticket:Pending={tab,session,wire:plan.wire,revision:plan.revision,token:randomBytes(32).toString("hex"),trade,signal};
      valid(state,ticket);
      const preview=await project({...trade,action:"preview"});
      if(!preview.receipt||preview.root!==account.root||preview.duplicate)throw error("conflict");
      if(preview.receipt.news?.evidenceHash!==news.evidenceHash||preview.receipt.news.responseHash!==news.responseHash)
        throw error("incomplete");
      valid(state,ticket);
      if(controller.signal.aborted)return;
      if(preview.receipt.status!=="filled")return end({decision,reason:preview.receipt.reason} satisfies Proposal);
      state.ticket=ticket;
      return end({review:{token:ticket.token,preview:preview.receipt,signal,decision},reason:signal.reason} satisfies Proposal);
    }catch(e){
      const code=e instanceof Error && Object.hasOwn(paperErrors,e.message)?e.message:"unavailable";
      return end({error:code},code==="denied"?403:code==="busy"?429:409);
    }finally{if(locked&&state)state.running=false;}
  };
  function install(server:ViteDevServer|PreviewServer){
    server.middlewares.use(handler);
    server.httpServer?.once("close",()=>{for(const id of tabs.keys())clear(id);});
  }
  const plugin:Plugin={name:"prismatik-paper",configureServer:install,configurePreviewServer:install};
  return {plugin,observe,handler};
}
