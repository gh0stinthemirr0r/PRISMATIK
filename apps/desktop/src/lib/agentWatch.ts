import { contiguousBars } from "./strategy.ts";
import { percent, type Snapshot } from "./markets.ts";
import { rankQueue, type ScanRow } from "./scanBoard.ts";
import { notices } from "./intelligence.ts";
import type { PaperAccount } from "./paper.ts";

export const agents={
  signal:"Opportunity", volume:"Volume", range:"Volatility", trend:"Trend", risk:"Exposure"
};
export type Agent=keyof typeof agents;
export type Policy={volume:number;range:number;watch:string[]|null;enabled:Agent[]};
export type Finding={
  id:string;agent:Agent;symbol:string;title:string;reason:string;at:number;
  bar:number;interval:number;hash:string;account:string;priceHash:string;
};
export type Reading={symbol:string;volume:number|null;range:number|null;moves:number[];direction:number};
export function policy():Policy{return {volume:2,range:2,watch:null,enabled:Object.keys(agents) as Agent[]};}

export function metrics(s:Snapshot,bar:number):Reading|null{
  const step=s.interval*60;
  const completed=s.bars.filter(b=>(b.time+step)*1000<=bar).slice(-21);
  if(completed.length!==21||(completed[20].time+step)*1000!==bar||bar>s.evidence[1].observedAt)return null;
  const market=s.provider==="Kraken"?"crypto":"stocks";
  if(completed.some((b,i)=>i>0&&!contiguousBars(completed[i-1].time,b.time,s.interval,market)))return null;
  const last=completed[20];
  const ratio=(get:(b:typeof last)=>number)=>{
    const mean=completed.slice(0,20).reduce((sum,b)=>sum+get(b),0)/20;
    const value=get(last)/mean;
    return mean>0&&Number.isFinite(value)?value:null;
  };
  const volume=ratio(b=>b.volume),range=ratio(b=>b.high/b.low-1);
  const moves=[1,5,20].map(k=>100*(last.close/completed[20-k].close-1));
  if(!moves.every(Number.isFinite))return null;
  return {symbol:s.asset,volume,range,moves,direction:moves.every(m=>m>0)?1:moves.every(m=>m<0)?-1:0};
}

// State transitions are scoped to the active policy. A repeated sweep of the
// same bar must not dispatch an alert twice. A missing bar never resets a latch.
export class WatchMemory {
  bars=new Map<string,number>();
  states=new Map<string,{at:number;value:string}>();
  risk="";
  change(key:string,at:number,value:string){
    const before=this.states.get(key);
    if(before&&before.at>=at)return false;
    this.states.set(key,{at,value});
    return !!value&&before?.value!==value;
  }
}

export function inspectWatch(rows:ScanRow[],account:PaperAccount,policy:Policy,memory:WatchMemory,now:number){
  const findings:Finding[]=[];
  const coverage:Reading[]=[];
  const can=(key:Agent)=>policy.enabled.includes(key);
  const eligible=rows.filter(r=>r.data&&r.signal?.status==="ready"&&r.signal.expiresAt>now&&
    r.signal.closeAt<=now&&r.data.retrievedAt<=now&&(!policy.watch||policy.watch.includes(r.symbol)));
  const emit=(r:ScanRow,agent:Agent,title:string,reason:string)=>{
    const bar=r.signal!.closeAt;
    findings.push({agent,symbol:r.symbol,at:now,bar,interval:r.data!.interval,hash:r.data!.evidence[1].hash,
      priceHash:r.data!.evidence[0].hash,account:account.root,id:[agent,r.symbol,bar,title].join("/"),title,reason});
  };
  const block=account.risk?.blocked??"";
  if(can("risk")&&block&&block!==memory.risk)findings.push({
    agent:"risk",symbol:"",title:"Account entry limit",reason:block,bar:0,at:now,interval:0,
    account:account.root,id:"risk/"+account.root+"/"+now,hash:"",priceHash:""
  });
  memory.risk=block;
  if(can("signal"))for(const r of notices(rankQueue(eligible),memory.bars,now)){
    emit(r,"signal",r.signal.action==="buy"?"Entry for review":"Exit for review",
      r.votes+" of 3 votes · "+r.signal.reason+" Default scanner limits passed at observation.");
  }
  for(const r of eligible){
    const bar=r.signal!.closeAt;
    const value=metrics(r.data!,bar);
    if(!value)continue;
    coverage.push(value);
    for(const key of ["volume","range"] as const){
      const result=value[key],limit=policy[key];
      if(!can(key)||result===null||!(limit>=1&&limit<=10))continue;
      if(memory.change(r.symbol+key,bar,result>=limit?"on":"")){
        emit(r,key,key==="range"?"Range expansion":"Unusual volume",
          result.toFixed(2)+"× the preceding 20-bar average "+(key==="range"?"high-to-low percentage range":"volume")+
          " · trigger "+limit+"×. No time-of-day adjustment.");
      }
    }
    if(can("trend")&&memory.change(r.symbol+"trend",bar,value.direction===0?"":String(value.direction))){
      emit(r,"trend",value.direction>0?"Aligned advance":"Aligned decline",
        "1 / 5 / 20 bar returns · "+value.moves.map(percent).join(" / ")+".");
    }
  }
  return {findings,coverage};
}
