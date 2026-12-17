import { instruments, sources, maxAge, readSnapshot, type Market, type Snapshot, type Quote } from "./markets.ts";
import type { PaperAccount } from "./paper.ts";
import type { ScanResult } from "./scanFeed.ts";
import type { Candidate } from "./scanBoard.ts";
import { contiguousBars } from "./strategy.ts";

export type Frame = {at:number; samples:Record<string,ScanResult>; account:PaperAccount|null};
export type Observation = {
  symbol:string; market:Market; quote:Quote; at:number; origin:Snapshot;
  points:{time:number; value:number}[]; returns:Map<number,number>; activity:number|null;
};
export function fresh(samples:Frame["samples"], interval:number, now:number) {
  return instruments.flatMap(asset=>{
    const snap=readSnapshot(samples[asset.symbol],asset,interval,now);
    return snap && snap.retrievedAt<=now && snap.evidence[0].observedAt<=now ? [snap] : [];
  });
}

// Use each venue's latest entire watchlist for marks. Never reuse a last known
// mark after expiry, or splice that ticker into the rule engine's bar evidence.
export function observations(snapshots:Snapshot[], now:number):Observation[] {
  const latest=new Map<string,Snapshot>();
  for(const s of snapshots){
    const t=s.evidence[0].observedAt;
    if(t<=now && now-t<maxAge && t>(latest.get(s.provider)?.evidence[0].observedAt??0))latest.set(s.provider,s);
  }
  const out:Observation[]=[];
  for(const {symbol,market} of instruments){
    const origin=latest.get(sources[market]);
    const quote=origin?.quotes.find(q=>q.symbol===symbol);
    if(!quote||!origin)continue;
    const at=quote.eventTime??origin.evidence[0].observedAt;
    if(at>now||now-at>=maxAge)continue;
    const s=snapshots.find(s=>s.asset===symbol);
    const bars=s?.bars.filter(b=>(b.time+s.interval*60)*1000<=s.evidence[1].observedAt).slice(-65)??[];
    const points=bars.map(b=>({time:b.time,value:b.close}));
    const returns=new Map<number,number>();
    for(let i=1;i<bars.length;i++)if(bars[i].time-bars[i-1].time===origin.interval*60){
      const r=bars[i].close/bars[i-1].close-1;
      if(Number.isFinite(r))returns.set(bars[i].time,r);
    }
    const avg=bars.slice(-21,-1).reduce((sum,b)=>sum+b.volume,0)/20;
    const ratio=bars.length>=21&&avg>0?bars.at(-1)!.volume/avg:NaN;
    out.push({symbol,market,quote,at,origin,points,returns,activity:Number.isFinite(ratio)?ratio:null});
  }
  return out;
}

export function correlate(a:Observation,b:Observation) {
  const pairs=[...a.returns].flatMap(([t,x])=>b.returns.has(t)?[[x,b.returns.get(t)!]]:[]);
  const n=pairs.length;
  if(n<12)return null;
  const x=pairs.reduce((v,p)=>v+p[0],0)/n, y=pairs.reduce((v,p)=>v+p[1],0)/n;
  let xy=0,xx=0,yy=0;
  for(const [i,j] of pairs){xy+=(i-x)*(j-y);xx+=(i-x)**2;yy+=(j-y)**2;}
  const r=xy/Math.sqrt(xx*yy);
  return Number.isFinite(r)?{r:Math.max(-1,Math.min(1,r)),n}:null;
}
export function portfolio(account:PaperAccount|null, tape:Observation[]) {
  if(!account)return null;
  const rows=account.positions.map(p=>{
    const obs=tape.find(o=>o.symbol===p.symbol);
    const micros=obs?Math.round(obs.quote.price*1e6):0;
    const value=Number.isSafeInteger(micros)&&micros>0?
      Number(BigInt(micros)*BigInt(p.quantity)/(obs?.market==="crypto"?1_000_000_000_000n:10_000n)):NaN;
    const mark=Number.isSafeInteger(value)?value:null;
    return {...p,obs,mark,pnl:mark===null?null:mark-p.costCents};
  });
  const cost=rows.reduce((sum,p)=>sum+p.costCents,0);
  const value=rows.reduce((sum,p)=>sum+(p.mark??0),0);
  const complete=rows.every(p=>p.mark!==null)&&Number.isSafeInteger(value+account.cashCents);
  const pairs=rows.flatMap((p,i)=>rows.slice(i+1).flatMap(q=>{
    const corr=p.obs&&q.obs&&correlate(p.obs,q.obs);
    return corr?[{a:p.symbol,b:q.symbol,...corr}]:[];
  })).sort((a,b)=>b.r-a.r);
  return {rows,pairs,cost, equity:complete?value+account.cashCents:null,
    open:complete?value-cost:null, exposure:complete?value:null};
}
export type Portfolio = NonNullable<ReturnType<typeof portfolio>>;
export function shock(book:Portfolio,crypto:number,stocks:number){
  if(book.exposure===null||![crypto,stocks].every(n=>Number.isFinite(n)&&n>=-100&&n<=100))return null;
  const loss=book.rows.reduce((s,p)=>s+p.mark!*(p.obs!.market==="crypto"?crypto:stocks)/100,0);
  return Number.isSafeInteger(Math.round(loss))?Math.round(loss):null;
}
/** Simple 14-bar average true range, in dollars. A previous close is required
 * even for the oldest range. Gaps cannot be filled with synthetic closes. */
export function averageRange(s:Snapshot,now:number) {
  const asset=instruments.find(i=>i.symbol===s.asset);
  if(!asset||s.retrievedAt>now||!readSnapshot(s,asset,s.interval,now))return null;
  const step=s.interval*60000;
  const bars=s.bars.filter(b=>b.time*1000+step<=s.evidence[1].observedAt).slice(-15);
  if(bars.length!==15||now-bars[14].time*1000>=2*step)return null;
  let sum=0;
  for(let i=1;i<15;i++){
    const prev=bars[i-1],b=bars[i];
    if(!contiguousBars(prev.time,b.time,s.interval,asset.market))return null;
    sum+=Math.max(b.high,prev.close)-Math.min(b.low,prev.close);
  }
  return sum>0&&Number.isFinite(sum)?sum/14:null;
}
export function notices(queue:Candidate[],previous:Map<string,number>,now:number){
  const fresh:Candidate[]=[];
  for(const row of queue){
    const id=[row.symbol,row.data.interval,row.signal.action].join("/");
    if(row.signal.expiresAt<=now||row.signal.closeAt>now||row.signal.closeAt<=(previous.get(id)??0))continue;
    previous.set(id,row.signal.closeAt);
    fresh.push(row);
  }
  return fresh;
}

// Explicitly bounded vocabulary. No user-entered text or market data enters a model.
export function intent(query:string) {
  const q=query.trim().toLowerCase();
  const asset=instruments.find(i=>new RegExp("\\b("+i.symbol+"|"+i.name.replace(/[^a-z ]/gi,"")+")\\b","i").test(q));
  const topic=/correlat|moves? (together|with|like)|diversif|co.?mov/.test(q)?"correlation":
    /risk|exposure|balance|p&l|profit|loss|position|cash|portfolio/.test(q)?"risk":
    /volume|activity|unusual/.test(q)?"volume":
    /opportun|queue|idea|signal|why|trade|buy|sell|review/.test(q)?"signal":
    /source|stale|feed|fresh|lag|health/.test(q)?"source":
    /brief|market|mover|changed|happening|breadth|summary|strong|weak/.test(q)?"brief":asset?"signal":"unknown";
  return {topic,symbol:asset?.symbol};
}
