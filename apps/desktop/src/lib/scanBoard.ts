import { readSnapshot, type Snapshot, type Asset } from "./markets.ts";
import { evaluatePaper, type PaperRule, type PaperSignal } from "./paperSignal.ts";
import { agreement, comparePriority, riskBlock, type ScanLimits } from "./scanner.ts";
import { outsideReview, type ScanResult } from "./scanFeed.ts";
import type { PaperAccount } from "./paper.ts";
import { entryRiskBlock } from "./paperRisk.ts";

export type ScanRow={
  asset:Asset; symbol:string; status:"pending"|"blocked"|"steady"|"eligible"|"limited"|"skipped";
  data?:Snapshot; signal?:PaperSignal; reason:string; held:boolean; key:string; votes:number;
};
export type Candidate=ScanRow & {signal:PaperSignal; data:Snapshot};
export function rankQueue(rows:readonly ScanRow[]):Candidate[]{
  return rows.filter((r):r is Candidate=>r.status==="eligible"&&!!r.data&&!!r.signal).sort(comparePriority);
}

export function scanRows(assets:readonly Asset[],samples:Record<string,ScanResult>,interval:number,now:number,
    account:PaperAccount|null,rule:PaperRule,limits:ScanLimits,skipped:Record<string,string>):ScanRow[]{
  const latest=new Map<string,Snapshot>();
  const verified=new Map<string,Snapshot>();
  for(const asset of assets){
    const raw=samples[asset.symbol];
    if(!raw||typeof raw==="string")continue;
    const snap=readSnapshot(raw,asset,interval,now);
    if(!snap)continue;
    verified.set(asset.symbol,snap);
    if((latest.get(asset.market)?.evidence[0].observedAt??0)<snap.evidence[0].observedAt)latest.set(asset.market,snap);
  }
  return assets.map(asset=>{
    const {symbol}=asset;
    const held=!!account?.positions.some(p=>p.symbol===symbol);
    const data=verified.get(symbol);
    const base={asset,symbol,data,held,key:"",votes:0};
    if(!data)return {...base,status:samples[symbol]?"blocked":"pending",reason:samples[symbol]?"Waiting for fresh data.":"Waiting for the next sweep."};
    if(!account)return {...base,status:"blocked",reason:"Waiting for a verified paper account."};
    const signal=evaluatePaper(data,now,held?"long":"flat",rule);
    if(signal.status!=="ready")return {...base,status:"blocked",reason:signal.reason};
    const guard=latest.get(asset.market)!;
    if(guard!==data&&outsideReview(guard,symbol,signal.priceMicros,now)){
      return {...base,status:"blocked",reason:"The newer watchlist quote needs a fresh bar check."};
    }
    const key=[interval,signal.closeAt,signal.action].join("/");
    const item={...base,key,signal,votes:agreement(signal)};
    if(signal.action==="wait")return {...item,status:"steady",reason:signal.reason};
    if(skipped[symbol]===key)return {...item,status:"skipped",reason:"Set aside until the next bar."};
    const reason=riskBlock(account,signal,limits,symbol) ||
      (account.risk && signal.action==="buy" ? entryRiskBlock(account.risk,limits.budgetCents,account.positions.length) : "");
    return {...item,status:reason?"limited":"eligible",reason:reason||signal.reason};
  });
}

// Show completed closes only. The last candle can still be provisional.
export function priceTrail(data:Snapshot){
  const values=data.bars.slice(0,-1).slice(-32).map(bar=>bar.close);
  if(values.length<2)return null;
  const low=Math.min(...values),high=Math.max(...values);
  const points=values.map((v,i)=>(1+98*i/(values.length-1)).toFixed(1)+","+
    (high===low?16:29-26*(v-low)/(high-low)).toFixed(1)).join(" ");
  return {points,rising:values.at(-1)!>=values[0],count:values.length};
}
