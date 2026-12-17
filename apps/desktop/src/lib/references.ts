import { terminalFetch } from "./terminalFetch.ts";
import { writable, get } from "svelte/store";
import {rememberPrices, type Prices} from "./newsReactions";
import { receipt, type Receipt } from "./newsSources";
import { activeFeeds, collectorInput } from "./newsGate";
import type { WebReport } from "./webResearch";
import { tabNonce } from "./localTab";
import { contextProviders,readContext,isNews,newsIds,type NewsId,type ContextProvider } from "./context";
import { periods,readiness,verified,type Reference } from "./feedPolicy";
import { contextPreferences } from "./contextPreferences";
import { advanceStudy,emptyStudy,type Study } from "./newsStudy";
import type { Snapshot } from "./markets";
import {activeCollector, type Archive} from "./newsHistory";

type Table=Partial<Record<ContextProvider,Reference>>;
export const references=writable<Table>({});
// Never persist web summaries or include them in research exports or replay.
export const webReports=writable<Partial<Record<string,WebReport>>>({});
export const newsStudies=writable<Partial<Record<NewsId,Study>>>({});
export const newsReadyAt=writable(0);
export const newsArchive=writable<Archive|null>(null);
export const archiveProblem=writable(false);
const muted=new Set<NewsId>();
// Only enabled feeds enter local research. No imported data or news text is
// persisted and the separately verified background archive remains isolated.
export const sessionNews=writable<Receipt[]>([]);
function remember(reading:NonNullable<Reference["reading"]>){
  const row=receipt(reading);
  if(!row)return;
  sessionNews.update(rows=>[...rows.slice(-1023),row]);
}
async function loadHistory(signal:AbortSignal){
  let archive:Archive|null=null;
  try {
    const res=await terminalFetch("/__news/history",{method:"POST",headers:{"X-Prismatik-Desk":"1","X-Prismatik-Tab":tabNonce()},
      cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(16000)])});
    if(!res.ok||!res.headers.get("content-type")?.includes("application/json"))throw Error();
    const body=await res.json();
    if(!Array.isArray(body?.records)||!Number.isSafeInteger(body.count)||typeof body.head!=="string")throw Error();
    archive=body as Archive;
  }catch{/* Preserve the archive on disk. No fallback to stale browser data. */}
  if(signal.aborted)return;
  archiveProblem.set(!archive);
  newsArchive.set(archive);
  const now=Date.now();
  const active=activeCollector(archive?.status,now);
  references.update(all=>{
    const table={...all};
    for(const id of newsIds){
      if(!active&&!table[id]?.collector)continue;
      const input=collectorInput(archive,id,now);
      if(!input){
        if(table[id]?.collector)delete table[id];
        continue;
      }
      table[id]={on:!muted.has(id),attempt:input.reading.observedAt,...input,collector:true};
    }
    return table;
  });
}
export const sessionBars=new Map<string,Prices>();
export function observeMarket(snapshot:Snapshot,now:number){
  rememberPrices(sessionBars,snapshot,now);
  const sources=get(references),studies=get(newsStudies);
  for(const id of newsIds){
    const source=sources[id];
    if(!source?.on&&!studies[id]?.pending)continue;
    const current=studies[id]??emptyStudy();
    const next=advanceStudy(current,source?.on?source.reading:undefined,snapshot,now,id);
    if(next!==current)newsStudies.update(state=>({...state,[id]:next}));
  }
}
const running=new Map<string,AbortController>();
const preferences=contextPreferences();
export const faults:Record<string,string>={
  policy:"An active, reviewed source policy is required.",
  credentials:"Complete the local access settings.",
  data:"The response did not match the required metric.",
  busy:"This source is rate limited. Wait at least one minute.",
  cooldown:"GDELT topics share one budget. Wait for the next slot.",
  denied:"Access denied. Review your credentials and plan.",
  offline:"Connections are disabled in offline mode.",
  timeout:"The source took too long to respond. Try again later.",
  upstream:"The provider reported a server error. Try again later.",
  network:"The connector could not reach the provider. Check network and TLS settings.",
  unavailable:"No verified response. Check the local connector and network."
};
async function request(path:string,signal:AbortSignal){
  const res=await terminalFetch("/__context/"+path,{method:"POST",headers:{"X-Prismatik-Desk":"1","X-Prismatik-Tab":tabNonce()},
    cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
  if(!res.headers.get("content-type")?.includes("application/json"))throw Error("unavailable");
  const value=await res.json();
  if(!res.ok||value?.error)throw Error(typeof value?.error==="string"?value.error:"unavailable");
  return value;
}
export async function contextStatus(signal:AbortSignal){
  try{return readiness(await request("status",signal));}catch{return null;}
}
function set(id:ContextProvider,value:Reference){
  references.update(all=>({...all,[id]:value}));
}
export async function validateContext(id:ContextProvider,manual?:AbortSignal){
  const current=get(references)[id];
  if(running.has(id)||manual?.aborted||(!manual&&!current?.on))return;
  const attempt=Date.now();
  if(isNews(id)){
    if(activeCollector(get(newsArchive)?.status,attempt))return;
    if(attempt<get(newsReadyAt))return;
    newsReadyAt.set(attempt+61000);
  }
  const controller=new AbortController();
  const signal=manual?AbortSignal.any([controller.signal,manual]):controller.signal;
  running.set(id,controller);
  if(current?.on&&preferences.read()[id])preferences.remember(id,attempt);
  set(id,{...current,on:!!current?.on,attempt,checking:true});
  try{
    const result=await request(id,signal);
    const reading=readContext(result,id,Date.now());
    if(!reading)throw Error("data");
    if(!signal.aborted){
      set(id,{on:!!current?.on,attempt,reading,previousPeriod:current?.reading?.asOf??undefined});
      if(current?.on)remember(reading);
    }
  }catch(e){
    const name=e instanceof Error?e.message:"";
    if(isNews(id)&&name==="busy")newsReadyAt.set(Date.now()+301000);
    if(!signal.aborted){
      // A transient outage clears the reading without revoking an explicit
      // recurring selection. No immediate retry or offline fallback.
      const on=!!current?.on&&!isNews(id)&&["busy","timeout","upstream","network","unavailable","offline"].includes(name);
      if(!on&&(current?.on||["policy","credentials","denied"].includes(name)))preferences.remember(id);
      set(id,{on,attempt,issue:Object.hasOwn(faults,name)?name:"unavailable"});
    }
  }finally{
    if(running.get(id)===controller){
      running.delete(id);
      if(signal.aborted&&get(references)[id]?.checking)set(id,{on:false,attempt});
    }
  }
}
export function toggleContext(id:ContextProvider){
  const current=get(references)[id];
  if(!current)return;
  if(current.on){
    preferences.remember(id);
    if(isNews(id)&&current.collector)muted.add(id);
    running.get(id)?.abort();
    sessionNews.update(rows=>rows.filter(r=>r.provider!==id));
    set(id,{...current,on:false,checking:false});
    if(isNews(id))newsStudies.update(state=>({...state,[id]:undefined}));
  }
  else if(!current.checking&&verified(id,Date.now(),undefined,current)){
    if(!current.collector)preferences.remember(id,current.attempt);
    if(isNews(id))muted.delete(id);
    if(current.reading&&!current.collector)remember(current.reading);
    set(id,{...current,on:true});
  }
}
// Serialize subscription updates. This route can only select connectors,
// never provide readings or call a model.
let lastSent:string|undefined;
let sync=Promise.resolve();
export function syncNews(){
  const ids=activeFeeds(get(references));
  const request=sync.then(async()=>{
    if(ids===lastSent)return;
    const res=await terminalFetch("/__paper/feeds",{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
      headers:{"X-Prismatik-Tab":tabNonce(),"X-Prismatik-Feeds":ids||"-"},signal:AbortSignal.timeout(5000)});
    if(!res.ok||!(await res.json())?.ok)throw Error("newsChanged");
    lastSent=ids;
  });
  sync=request.catch(()=>{lastSent=undefined;});
  return request;
}
// A context metric is a dated observation. It is never a quote source for the
// trade desk. Only explicitly enabled connections refresh in the visible workspace.
export function maintainReferences(){
  const lifecycle=new AbortController();
  let restoreAt=Object.keys(preferences.read()).length>0?0:Infinity;
  lastSent=undefined;
  const unsubscribe=references.subscribe(()=>{void syncNews().catch(()=>{});});
  let next=0,pending=false;
  function update(){
    if(document.hidden||lifecycle.signal.aborted)return;
    if(Date.now()>=restoreAt){
      restoreAt=Infinity;
      void contextStatus(lifecycle.signal).then(info=>{
        if(lifecycle.signal.aborted)return;
        // A worker restart may overlap startup. Only retry the local readiness
        // probe. Provider access still requires the stored choice and policy.
        if(!info||!info.built||!info.store||info.offline){
          restoreAt=Date.now()+30000;
          return;
        }
        for(const [id,attempt] of preferences.resume(info,Date.now())){
          // A saved switch is never a reading. Rust rechecks the actual
          // policy before fetching anything, even after a successful preflight.
          if(!get(references)[id])set(id,{on:true,attempt});
        }
        update();
      });
    }
    if(!pending&&Date.now()>=next){
      pending=true;
      next=Date.now()+20000;
      void loadHistory(lifecycle.signal).finally(()=>pending=false);
    }
    const table=get(references);
    for(const id of contextProviders){
      const item=table[id];
      // Stagger startup and respect the previous attempt's refresh cadence.
      if(item?.on&&!item.collector&&!item.reading&&!item.checking&&Date.now()-item.attempt>=periods[id]*60000){
        void validateContext(id);
        break;
      }
      if(item?.on&&!item.collector&&item.reading&&!item.checking&&Date.now()-item.reading.observedAt>=periods[id]*60000){
        void validateContext(id);
      }
    }
  }
  const timer=setInterval(update,5000);
  document.addEventListener("visibilitychange",update);
  update();
  return ()=>{
    lifecycle.abort();
    clearInterval(timer);
    document.removeEventListener("visibilitychange",update);
    for(const controller of running.values())controller.abort();
    running.clear();
    references.set({});
    unsubscribe();
    webReports.set({});
    newsStudies.set({});
    sessionNews.set([]);
    sessionBars.clear();
    newsArchive.set(null);
    archiveProblem.set(false);
    muted.clear();
  };
}
