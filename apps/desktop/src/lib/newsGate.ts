import { isNews, isRelease, newsIds, releaseIds, readContext, type ContextReading } from "./context.ts";
import type { NewsLabel, PaperVotes } from "./paperAI.ts";
import { attention } from "./newsStudy.ts";
import { activeCollector, latestReading, type Archive } from "./newsHistory.ts";
import { instruments } from "./markets.ts";
import type { Reference } from "./feedPolicy.ts";
import { webLifetime, type WebInput } from "./webResearch.ts";

export const reviewFeeds = [...newsIds,...releaseIds];
export type ReviewFeed = typeof reviewFeeds[number];
export type ReviewTable = Partial<Record<ReviewFeed,Reference>>;
export type NewsEvidence = {
  verdict:"clear"; rationale:"routine_coverage"|"mixed_activity"; model:string;
  promptHash:string; responseHash:string; evidenceHash:string;
  reviewedAt:number; validUntil:number; sources:{id:string;hash:string;observedAt:number}[];
};
export type FeedPlan = {
  labels:(NewsLabel & {id:ReviewFeed|"openai-web"})[]; sources:NewsEvidence["sources"]; wire:string; until:number; blocked:string;
};
export function newsBinding(symbol:string,plan:FeedPlan,model:number,ai:boolean,votes:PaperVotes|null,
    effort:import("./modelChoice.ts").Effort="default"){
  if(plan.blocked||!plan.wire||!votes)return "";
  return JSON.stringify([symbol,plan.wire,model,ai?votes:null,effort]);
}
export const activeFeeds=(table:ReviewTable)=>reviewFeeds.filter(id=>table[id]?.on).join(",");
// A past batch may still be useful for research. Only the current grant and
// a live collector can supply new paper reviews.
export function collectorInput(archive:Archive|null,id:ReviewFeed,now:number){
  const status=archive?.status;
  if(!status||!activeCollector(status,now))return;
  const batch=archive.records.findLast(r=>r.id===id);
  if(!batch||batch.observedAt<status.start||batch.observedAt>now||
    (status.source===id&&status.last>batch.observedAt&&!["ok","requesting","waiting"].includes(status.status)))return;
  const reading=latestReading(batch);
  if(!reading?.asOf||now-reading.observedAt>=1_200_000||now-Date.parse(reading.asOf)>=3_600_000)return;
  return {reading,collectorUntil:Math.min(status.until,status.heartbeat+65_000)};
}
export function requiredFeeds(symbol:string):ReviewFeed[] {
  const asset=instruments.find(a=>a.symbol===symbol);
  if(!asset)return [];
  if(asset.market==="stocks")return ["gdelt-us-stocks","finnhub-news"];
  return symbol==="BTC"?["gdelt","finnhub-crypto"]:["finnhub-crypto"];
}
export function feedLabel(r:ContextReading,previous?:string):NewsLabel["activity"]|undefined {
  if(isNews(r.provider)){
    const result=attention(r,r.observedAt);
    if(!result)return;
    if(!r.value)return "quiet";
    if(result.elevated)return "elevated";
    return result.ratio>1?"above_prior":result.ratio<1?"below_prior":"present";
  }
  if(!isRelease(r.provider)||!r.asOf)return;
  if(r.provider==="bls-cpi"||r.provider==="sec-filings"){
    if(previous&&previous>r.asOf)return;
    return !previous?"baseline":previous===r.asOf?"unchanged":"new_period";
  }
  return r.value===0?"quiet":"present";
}

// This runs twice. The UI previews labels and the server separately derives
// them from its trusted, per-tab provider observations. No replay/file inputs.
export function feedPlan(symbol:string,quoteAt:number,now:number,table:ReviewTable,web?:WebInput):FeedPlan {
  const required=requiredFeeds(symbol);
  const stock=required.includes("gdelt-us-stocks");
  const plan:FeedPlan={labels:[],sources:[],wire:"",until:Number.MAX_SAFE_INTEGER,blocked:""};
  const fail=(blocked:string)=>({...plan,blocked,wire:""});
  if(!required.length||!Number.isSafeInteger(now)||!Number.isSafeInteger(quoteAt)||quoteAt<=0||quoteAt>now)
    return fail("Wait for a fresh market quote.");
  for(const id of reviewFeeds){
    const ref=table[id];
    if(!ref?.on||!(required.includes(id)||id==="bls-cpi"||stock&&id.startsWith("gdelt-us-")||
      id==="sec-filings"&&symbol==="AAPL"))continue;
    const r=ref.reading&&readContext(ref.reading,id,ref.reading.observedAt);
    if(!r||ref.issue||ref.checking)return fail("Waiting for a verified "+id+" reading.");
    if(r.observedAt>quoteAt)return fail("Waiting for a quote after the latest news.");
    const until=Math.min(ref.collector?ref.collectorUntil??0:Infinity,
      r.observedAt+(id.startsWith("finnhub-")?15:20)*60_000,
      isNews(id)?Date.parse(r.asOf!)+3_600_000:Infinity);
    // Macro and filing checks are supplemental for a short period only.
    if(now>=until){
      if(id==="bls-cpi"||id==="sec-filings")continue;
      return fail("The "+id+" reading has expired.");
    }
    const activity=feedLabel(r,ref.previousPeriod);
    if(!activity)return fail("Incomplete coverage for "+id+".");
    plan.until=Math.min(plan.until,until);
    plan.labels.push({id,activity});
    plan.sources.push({id,hash:r.hash,observedAt:r.observedAt});
  }
  if(web&&web.symbol===symbol&&now<web.observedAt+webLifetime){
    if(!Number.isSafeInteger(web.observedAt)||web.observedAt<=0||web.observedAt>quoteAt||
      !/^[a-f0-9]{64}$/.test(web.hash)||!["routine","event_risk","uncertain"].includes(web.activity))
      return fail("Waiting for a fresh quote after web research.");
    plan.labels.push({id:"openai-web",activity:web.activity});
    plan.sources.push({id:"openai-web",hash:web.hash,observedAt:web.observedAt});
    plan.until=Math.min(plan.until,web.observedAt+webLifetime);
  }
  if(!plan.labels.some(l=>l.id==="openai-web"||required.some(id=>id===l.id)))return fail("Enable a news feed or run a cited web search.");
  plan.wire=plan.sources.map((s,i)=>[s.id,plan.labels[i].activity,s.observedAt,s.hash].join(":")).join(",");
  return plan;
}
