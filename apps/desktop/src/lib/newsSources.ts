import {
  contextSchema, isNews, isRelease, readContext, type ContextReading, type NewsId, type ReleaseId,
} from "./context.ts";
import { attention } from "./newsStudy.ts";
import { keyCount } from "./newsReplay.ts";

export type Source = NewsId | ReleaseId;
export type Receipt = ContextReading & {provider:Source; asOf:string};
export type Observation = {
  reading:Receipt;
  state:"event"|"quiet"|"baseline"|"revision"|"repeat"|"incomplete";
  ratio?:number;
  previous?:Receipt;
};
export type SourceEvent = {
  topic:Source; at:number; observedAt:number; hash:string; ratio?:number;
  anchor:Observation; peers:Observation[]; activity:"multiple"|"single"|"unknown";
};
const hour=3_600_000;
const family=(id:Source)=>isNews(id)?"GDELT":id.startsWith("finnhub")?"Finnhub":id==="bls-cpi"?"BLS":"SEC";
export const sourceLabel=(id:Source)=>family(id)+" · "+contextSchema[id].metric;
export function scope(topic:NewsId):Source[] {
  return topic==="gdelt" ? [topic,"finnhub-crypto","bls-cpi"] : [topic,"finnhub-news","bls-cpi","sec-filings"];
}
export function receipt(r:ContextReading): Receipt | undefined {
  if ((!isNews(r.provider)&&!isRelease(r.provider))||!r.asOf) return;
  const valid=readContext(r,r.provider,r.observedAt);
  if(valid?.asOf)return {...valid,provider:r.provider,asOf:valid.asOf};
}

// Deduplicate by period within each feed. Preserve subsequent corrections as
// evidence, without allowing revisions to rewrite a previously timed event.
function classify(r:Receipt, previous?:Receipt):Observation {
  const current={reading:r,previous};
  if (previous && r.asOf < previous.asOf) return {...current,state:"incomplete"};
  if (previous?.asOf===r.asOf) {
    if (r.value!==previous.value || r.coverage?.total!==previous.coverage?.total) return {...current,state:"revision"};
    return {...current,state:"repeat"};
  }
  if (isNews(r.provider)) {
    const signal=attention(r,r.observedAt);
    if (!signal) return {...current,state:"incomplete"};
    return {...current,state:r.value>0?"event":"quiet",ratio:signal.ratio};
  }
  if (r.provider==="bls-cpi" || r.provider==="sec-filings") {
    // A first retrieval can be months old. Only a newly observed period
    // against a known baseline is eligible. Never infer a release time.
    if(!previous)return {...current,state:"baseline"};
    const gap=r.observedAt-previous.observedAt;
    const timely=r.provider==="sec-filings"
      ? gap<=2*hour && r.observedAt-Date.parse(r.asOf)<2*24*hour
      : gap<=12*hour;
    return {...current,state:timely?"event":"baseline"};
  }
  return {...current,state:r.value>0?"event":"quiet"};
}

// Each comparison uses exactly one topic, one relevant Finnhub category and
// the applicable public series. Unknown coverage never supplies a negative.
export function compareSources(input:readonly Receipt[], topic:NewsId, anchor:Source, cutoff:number) {
  const ids=scope(topic);
  const timeline:Observation[]=[];
  const latest=new Map<Source,Observation>();
  const eligible=new Map<Source,Observation>();
  const events:SourceEvent[]=[];
  const sorted=input.filter(r=>ids.includes(r.provider)&&r.observedAt<=cutoff)
    .sort((a,b)=>a.observedAt-b.observedAt||ids.indexOf(a.provider)-ids.indexOf(b.provider));
  for (let i=0;i<sorted.length;) {
    const observedAt=sorted[i].observedAt;
    let end=i+1;
    while(end<sorted.length && sorted[end].observedAt===observedAt)end++;
    const batch=sorted.slice(i,end).map(r=>classify(r,latest.get(r.provider)?.reading));
    // Simultaneous observations are never used as evidence of lead time.
    for(const a of batch) {
      const r=a.reading;
      if(r.provider!==anchor || a.state!=="event")continue;
      const peers=[...eligible.values()].filter(p=>family(p.reading.provider)!==family(anchor)
        && observedAt-p.reading.observedAt<=hour);
      const activity=peers.some(p=>p.state==="event")?"multiple":peers.length?"single":"unknown";
      events.push({topic:anchor,at:Date.parse(r.asOf),observedAt,hash:r.hash,ratio:a.ratio,anchor:a,peers,activity});
    }
    for(const o of batch){
      const id=o.reading.provider;
      timeline.push(o);
      if(o.state==="incomplete")continue;
      latest.set(id,o);
      if(o.state==="event"||o.state==="quiet")eligible.set(id,o);
      else if(o.state!=="repeat")eligible.delete(id);
    }
    i=end;
  }
  return {ids,timeline,latest,events};
}

export const maxSourceBytes=2*1024*1024;
// A file is a separate, unverified research run. No text or arbitrary URLs.
export async function sourceFile(buffer:ArrayBuffer, now:number) {
  if(!(buffer instanceof ArrayBuffer)||!buffer.byteLength||buffer.byteLength>maxSourceBytes||
      !Number.isSafeInteger(now)||now<=0||now>8_640_000_000_000_000)throw Error("Use a file of at most 2 MiB.");
  let text:string,rows:unknown;
  try{
    text=new TextDecoder("utf-8",{fatal:true}).decode(buffer);
    rows=JSON.parse(text);
  }catch{throw Error("Choose a UTF-8 JSON file.");}
  if(!Array.isArray(rows)||!rows.length||rows.length>10000)throw Error("Choose an array of 1 to 10,000 observations.");
  const digest=await crypto.subtle.digest("SHA-256",buffer);
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  const readings:Receipt[]=[];
  let last=0, fields=0;
  for(const [i,row] of rows.entries()){
    const invalid=()=>Error("Row "+(i+1)+" has invalid fields, source, value or receipt time.");
    if(!row||typeof row!=="object"||Array.isArray(row)||typeof row.source!=="string"||
       (!isRelease(row.source)&&!isNews(row.source))||!Number.isSafeInteger(row.observedAt)||
       row.observedAt<=last||row.observedAt>now)throw invalid();
    const id:Source=row.source;
    const keys=["source","observedAt","asOf","value",...(isNews(id)?["coverage"]:[])];
    if(Object.keys(row).length!==keys.length||!keys.every(k=>Object.hasOwn(row,k)))throw invalid();
    const {metric,unit}=contextSchema[id];
    const r=receipt({provider:id,metric,unit,hash,value:row.value,asOf:row.asOf,observedAt:row.observedAt,
      ...(isNews(id)?{coverage:row.coverage}:{})});
    if(!r)throw invalid();
    fields+=keys.length+(r.coverage?Object.keys(r.coverage).length:0);
    readings.push(r);
    last=row.observedAt;
  }
  if(keyCount(text)!==fields)throw Error("Duplicate fields are not allowed.");
  return {readings,hash};
}
