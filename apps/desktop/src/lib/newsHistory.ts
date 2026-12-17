import { isNews,topics,type ContextReading,type NewsId } from "./context.ts";
import {attention} from "./newsStudy.ts";
import type {NewsEvent} from "./newsReactions.ts";

export type Collector={
  start:number;until:number;attempts:number;successes:number;failures:number;
  source:string;last:number;next:number;status:string;heartbeat:number;
};
export type Bin={at:number;value:number;total?:number};
export type Batch={id:string;observedAt:number;hash:string;bins:Bin[]};
export type Archive={status:Collector|null;records:Batch[];head:string;root:string;count:number};
export type Point={at:number;hits:number;total:number;share:number;observedAt:number;hash:string;revisions:number;
  tone?:{value:number;observedAt:number;hash:string}};
export const step=900_000;
export const stopped=new Set(["policy","denied","credentials","storage","stopped","expired"]);
export function activeCollector(s:Collector|null|undefined,now:number){
  return !!s&&!stopped.has(s.status)&&s.start<=now&&s.until>now&&s.heartbeat<=now&&now-s.heartbeat<65_000;
}

// One batch is a single retrieval of up to 24 hours, never a day of previously
// known information. Compute priors from earlier contiguous bins in that batch.
export function latestReading(b:Batch):ContextReading|undefined {
  if(!isNews(b.id))return;
  const current=b.bins.at(-1);
  if(!current?.total)return;
  let priorTotal=0,priorHits=0,bins=0;
  for(let i=b.bins.length-2;i>=0;i--){
    const row=b.bins[i];
    if(!row.total||row.at!==current.at-(bins+1)*step)break;
    priorHits+=row.value;
    priorTotal+=row.total;
    bins++;
  }
  const coverage=bins>=2&&Number.isSafeInteger(priorTotal)?{priorTotal,priorHits,bins,minutes:15,total:current.total}:undefined;
  return {provider:b.id,observedAt:b.observedAt,hash:b.hash,metric:topics[b.id].metric,unit:"articles",
    value:current.value,asOf:new Date(current.at).toISOString().slice(0,19)+"Z",coverage};
}

function pool(points:{hits:number;total:number}[],n:number){
  const slice=points.slice(n,n+4);
  const total=slice.reduce((s,p)=>s+p.total,0);
  return slice.reduce((s,p)=>s+p.hits,0)/total;
}
function change(points:{at:number;hits:number;total:number}[]){
  const recent=points.slice(-8);
  const joined=recent.length===8&&recent.every((r,i)=>!i||r.at-recent[i-1].at===step);
  return joined?(pool(recent,4)-pool(recent,0))*10000:null;
}

export function historyFor(records:Batch[],topic:NewsId,cutoff=Number.MAX_SAFE_INTEGER){
  const latest=new Map<number,Point>();
  const tone=new Map<number,NonNullable<Point["tone"]>>();
  const events:NewsEvent[]=[];
  const paired:NewsEvent[]=[];
  const waiting=new Map<number,NewsEvent>();
  const seen=new Set<number>();
  let revisions=0,requests=0,lastObserved=0;
  for(const b of records){
    if(b.observedAt>cutoff||b.observedAt<=lastObserved)continue;
    lastObserved=b.observedAt;
    if(b.id===topic+"-tone"){
      for(const row of b.bins)if(row.at+step<=b.observedAt){
        tone.set(row.at,{value:row.value,observedAt:b.observedAt,hash:b.hash});
        const event=waiting.get(row.at);
        // A delayed tone is a new information event. It never enters a
        // decision at the earlier time the count was received.
        if(event&&b.observedAt-row.at<=4*step){
          paired.push({...event,observedAt:b.observedAt,tone:row.value,toneHash:b.hash});
          waiting.delete(row.at);
        }
      }
      requests++;
      continue;
    }
    if(b.id!==topic)continue;
    requests++;
    for(const row of b.bins){
      if(!row.total||row.at+step>b.observedAt)continue;
      const old=latest.get(row.at);
      if(old&&old.hits===row.value&&old.total===row.total)continue;
      if(old)revisions++;
      latest.set(row.at,{at:row.at,hits:row.value,total:row.total,share:row.value/row.total,
        observedAt:b.observedAt,hash:b.hash,revisions:old?old.revisions+1:0});
    }
    const reading=latestReading(b);
    const signal=attention(reading,b.observedAt);
    if(!signal||seen.has(signal.bin))continue;
    seen.add(signal.bin);
    // Freeze the first eligible comparison. Later revisions are available
    // for inspection but never change the original signal or its timestamp.
    const score=tone.get(signal.bin);
    const momentum=change(b.bins.slice(-8).flatMap(r=>r.total?[{at:r.at,hits:r.value,total:r.total}]:[]));
    const event={topic,at:signal.bin,ratio:signal.ratio,observedAt:b.observedAt,hash:b.hash,
      ...(momentum!==null?{momentum}:{}),...(score&&b.bins.at(-1)!.value>0?{tone:score.value,toneHash:score.hash}:{})};
    events.push(event);
    if(event.tone!==undefined)paired.push(event);
    else if(b.bins.at(-1)!.value>0)waiting.set(signal.bin,event);
  }
  const points=[...latest.values()].sort((a,b)=>a.at-b.at);
  let gaps=0;
  for(const [i,p] of points.entries()){
    if(i)gaps+=(p.at-points[i-1].at)/step-1;
    if(p.hits&&tone.has(p.at))p.tone=tone.get(p.at);
  }
  const momentum=change(points);
  const scored=points.filter(p=>p.tone);
  return {points,events,paired,requests,revisions,gaps,momentum,latest:points.at(-1),scored:scored.length};
}

export function describeStatus(s:Collector|null|undefined,now:number){
  if(!s)return "No active collection";
  if(now>=s.until||s.status==="expired")return "Session expired";
  if(stopped.has(s.status))return s.status==="stopped"?"Stopped":"Review required";
  if(!activeCollector(s,now))return "Collector unavailable";
  switch (s.status){
    case "busy": return "Rate limited";
    case "timeout": return "Timed out";
    case "network": return "Connection failed";
    case "upstream": return "Provider error";
    case "data": return "Invalid timeline";
    case "requesting": return "Requesting";
    case "ok": return "Collecting";
    case "waiting": return "Scheduled";
    default: return "Waiting to retry";
  }
}
