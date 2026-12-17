import { createHash } from "node:crypto";
import { CoachError, webEvents, type ModelSession } from "./openai-provider.ts";
import type { Effort } from "./src/lib/modelChoice.ts";
import { webPrompt, type WebReport } from "./src/lib/webResearch.ts";

const hash=(text:string)=>createHash("sha256").update(text).digest("hex");
function reject():never{throw new CoachError("incomplete");}
function link(input:unknown){
  if(typeof input!=="string"||input.length>2048||/[\s\\]/.test(input))reject();
  let u:URL;
  try{u=new URL(input);}catch{return reject();}
  if(u.protocol!=="https:"||u.username||u.password||u.port||
    !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(u.hostname)||/\.(local|localhost|internal)$/.test(u.hostname))reject();
  return u;
}
// Web messages stay in this tab. Only fixed risk codes and digests can enter
// a paper review. A plausible answer without an actual search is rejected.
export function parseResearch(events:string,symbol:string,model:string,observedAt:number):WebReport{
  const promptHash=hash(webPrompt(symbol));
  let final,done=false,streamed="";
  for(const frame of events.replace(/\r\n?/g,"\n").split("\n\n")){
    const payload=frame.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trimStart()).join("\n");
    if(!payload)continue;
    if(done)reject();
    if(payload==="[DONE]"){if(!final)reject();done=true;continue;}
    let e;
    try{e=JSON.parse(payload);}catch{reject();}
    if(final||typeof e?.type!=="string"||/error|failed|incomplete|cancelled|refusal/.test(e.type))reject();
    if(e.type==="response.output_text.delta"){
      if(typeof e.delta!=="string")reject();
      streamed+=e.delta;
    }
    if(e.type==="response.completed"){
      final=e.response;
      if(final?.status!=="completed"||final.error||final.incomplete_details||!Array.isArray(final.output))reject();
    }
  }
  if(!final||streamed.length>6000)reject();
  let searched=false;
  const items=final.output.filter((v:{type:string})=>v?.type!=="reasoning");
  const msg=items.pop();
  for(const item of items){
    if(item?.type!=="web_search_call"||item.status!=="completed")reject();
    if(item.action?.type==="search")searched=true;
  }
  const content=msg?.content?.[0];
  if(!searched||msg?.type!=="message"||msg.role!=="assistant"||msg.status!=="completed"||
    !Array.isArray(msg.content)||msg.content.length!==1||content?.type!=="output_text"||
    content.text!==streamed||!Array.isArray(content.annotations)||!content.annotations.length||
    content.annotations.length>24||/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/.test(streamed))reject();
  const match=/^(ROUTINE|EVENT_RISK|UNCERTAIN)\|(\d{4}-\d{2}-\d{2}|UNKNOWN)\n/.exec(streamed);
  if(!match)reject();
  const published=match[2];
  const hosts=new Set<string>();
  const parts:WebReport["parts"]=[];
  let offset=match[0].length;
  // Annotation offsets are character indices. Build plain text and links,
  // never execute Markdown or use a URL from the free-form message itself.
  const chars=Array.from(streamed);
  for(const a of content.annotations){
    const start=a?.start_index,end=a?.end_index;
    if(a?.type!=="url_citation"||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
       start<offset||start>=end||end>chars.length||typeof a.title!=="string")reject();
    const url=link(a.url);
    const text=url.hostname.replace(/^www\./,"");
    hosts.add(text);
    parts.push({text:chars.slice(offset,start).join("")},{text,url:url.href,title:a.title.slice(0,200)});
    offset=end;
  }
  parts.push({text:chars.slice(offset).join("")});
  if(parts.filter(p=>!p.url).map(p=>p.text).join("").trim().length<24)reject();
  const day=Date.parse(published);
  const recent=Number.isFinite(day)&&new Date(day).toISOString().slice(0,10)===published&&
    day<=observedAt&&observedAt-day<2*86400000;
  const activity=match[1]==="EVENT_RISK"?"event_risk":match[1]==="ROUTINE"&&hosts.size>=2&&recent?"routine":"uncertain";
  return {symbol,model,observedAt,published,activity,parts,promptHash,
    hash:hash(JSON.stringify({symbol,model,promptHash,observedAt,activity,output:final.output.filter((v:{type:string})=>v.type!=="reasoning")}))};
}
export async function researchNews(session:ModelSession,index:number,symbol:string,signal:AbortSignal,effort:Effort="default"){
  const {events,model}=await webEvents(session,index,webPrompt(symbol),signal,effort);
  return parseResearch(events,symbol,model,Date.now());
}
