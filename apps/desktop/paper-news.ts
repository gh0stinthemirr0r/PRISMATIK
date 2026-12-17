import { isNews, isRelease, readContext, type ContextReading } from "./src/lib/context.ts";
import { activeCollector, type Archive } from "./src/lib/newsHistory.ts";
import { activeFeeds, collectorInput, feedPlan, reviewFeeds, type ReviewTable } from "./src/lib/newsGate.ts";
import type { WebInput } from "./src/lib/webResearch.ts";

// The client can enable existing sources. Only the local provider and verified
// archive bridges supply readings. User files have no input path here.
export function createNewsBook(clock=Date.now,session?:(key:string)=>object|undefined) {
  type Entry={table:ReviewTable;revision:number;reports:Map<string,{input:WebInput;identity:object}>};
  const tabs=new Map<string,Entry>();
  let sequence=0;
  function entry(tab:string){
    if(!/^[a-f0-9]{64}$/.test(tab))throw Error("denied");
    let row=tabs.get(tab);
    if(!row){
      if(tabs.size>=128)tabs.delete(tabs.keys().next().value!);
      row={table:{},revision:++sequence,reports:new Map()};
    }
    tabs.delete(tab);
    tabs.set(tab,row);
    return row;
  }
  function enable(tab:string,ids:string){
    const next:ReviewTable={};
    for(const id of reviewFeeds)if(ids.split(",").includes(id))next[id]={on:true,attempt:0};
    if(activeFeeds(next)!==ids)throw Error("invalid");
    const row=entry(tab);
    if(activeFeeds(row.table)!==ids)row.revision=++sequence;
    for(const id of reviewFeeds){
      const ref=row.table[id];
      if(ref)ref.on=!!next[id];
      else if(next[id])row.table[id]=next[id];
    }
  }
  function observe(tab:string,id:string,reading?:ContextReading,collector=false){
    if(!isNews(id)&&!isRelease(id))return;
    const row=entry(tab), previous=row.table[id];
    const value=reading&&readContext(reading,id,reading.observedAt);
    const valid=value && value.observedAt<=clock() && value.observedAt>=(previous?.reading?.observedAt??0);
    if(valid&&previous?.reading?.hash===value.hash&&previous.reading.observedAt===value.observedAt)return;
    // A failed check followed by the same archive batch must not revive a ticket.
    if(previous?.on&&(previous.reading||valid))row.revision=++sequence;
    row.table[id]={on:!!previous?.on,attempt:clock(),collector,reading:valid?value:undefined,
      previousPeriod:previous?.reading?.asOf??undefined};
  }
  function archive(tab:string,data:Archive|null){
    const now=clock(), row=entry(tab);
    const active=activeCollector(data?.status,now);
    for(const id of reviewFeeds){
      if(!isNews(id)||!active&&!row.table[id]?.collector)continue;
      const input=collectorInput(data,id,now);
      observe(tab,id,input?.reading,true);
      const ref=row.table[id];
      if(ref){ref.collector=true;ref.collectorUntil=input?.collectorUntil;}
    }
  }
  function research(tab:string,report:WebInput,identity:object){
    const {symbol,observedAt,activity,hash}=report;
    if(session?.(tab)!==identity||observedAt>clock())throw Error("expired");
    const row=entry(tab);
    row.reports.set(symbol,{input:{symbol,observedAt,activity,hash},identity});
    row.revision=++sequence;
  }
  function check(tab:string,symbol:string,quoteAt:number,wire:unknown,revision?:number){
    const row=tabs.get(tab);
    if(!row||typeof wire!=="string"||!wire)throw Error("news");
    const web=row.reports.get(symbol);
    const plan=feedPlan(symbol,quoteAt,clock(),row.table,web&&web.identity===session?.(tab)?web.input:undefined);
    if(plan.blocked||plan.wire!==wire||revision!==undefined&&revision!==row.revision)throw Error("newsChanged");
    return {...plan,revision:row.revision};
  }
  return {enable,observe,archive,research,check};
}
export type NewsBook=ReturnType<typeof createNewsBook>;
