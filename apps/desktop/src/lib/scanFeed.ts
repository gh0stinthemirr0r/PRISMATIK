import { instruments, maxAge, type Asset, type Market, type Snapshot } from "./markets.ts";
import type { Issue } from "./feed.ts";
import type { ScanLimits } from "./scanner.ts";
import type { PaperAccount, PaperProjection } from "./paper.ts";
import type { AssistantStatus } from "./lessons.ts";

export type ScanRequest={
  account:PaperAccount; limits:ScanLimits; auth:AssistantStatus; model:number; ai:boolean; consent:string;
  effort:import("./modelChoice.ts").Effort;
  finish:(message:string,result?:PaperProjection,failed?:boolean)=>void;
};
export type ScanResult=Snapshot|Issue;

// The watchlist leg of a newer request can invalidate a quote before the
// next bar request for this instrument. Never splice new prices onto old bars.
export function outsideReview(latest:Snapshot,symbol:string,micros:number,now:number):boolean{
  const quote=latest.quotes.find(q=>q.symbol===symbol);
  if(!quote)return true;
  const at=quote.eventTime??latest.evidence[0].observedAt;
  return now-at>=maxAge || at>now || Math.abs(Math.round(quote.price*1e6)-micros)>micros*.005;
}

type ScanSource=(asset:Asset,signal:AbortSignal)=>Promise<ScanResult>;
export function runSweep(market:Market,read:ScanSource,update:(asset:Asset,result:ScanResult)=>void,
  progress:(asset:Asset|null)=>void, startAfter=0){
  const assets=instruments.filter(a=>a.market===market);
  const controller=new AbortController();
  let index=0,failures=0;
  let timer:ReturnType<typeof setTimeout>;
  async function step(){
    if(controller.signal.aborted)return;
    const asset=assets[index];
    progress(asset);
    if(controller.signal.aborted)return;
    const result=await read(asset,controller.signal).catch(()=>"unavailable" as const);
    if(controller.signal.aborted)return;
    progress(null);
    // A missing session or source policy affects the entire provider. Wait
    // for an explicit retry. A single malformed bar affects just this symbol.
    if(typeof result==="string" && !["data","busy","unavailable"].includes(result)){
      for(const item of assets){
        if(controller.signal.aborted)return;
        update(item,result);
      }
      return;
    }
    update(asset,result);
    if(controller.signal.aborted)return;
    const backoff=result==="busy"||result==="unavailable";
    failures=backoff?Math.min(failures+1,5):0;
    if(!backoff||failures>1)index=(index+1)%assets.length;
    // One in-flight snapshot per source. Two requests per snapshot, one
    // governor cell per second. Never catch up in bursts after a pause.
    timer=setTimeout(step,backoff?Math.min(60000,3000*2**(failures-1)):2500);
  }
  timer=setTimeout(step,startAfter);
  return ()=>{clearTimeout(timer);controller.abort();};
}
