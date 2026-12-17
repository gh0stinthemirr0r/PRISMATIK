import { correlate,type Observation } from "./intelligence.ts";
import { change } from "./markets.ts";
export type NodePoint={symbol:string;x:number;y:number;corr:ReturnType<typeof correlate>;positive:boolean;size:number};
export function orbits(rows:Observation[],selection:string,angle:number):NodePoint[]{
  const center=rows.find(t=>t.symbol===selection)??rows[0];
  if(!center)return [];
  const nodes=rows.filter(t=>t!==center).map(t=>({t,corr:correlate(t,center)}))
    .sort((a,b)=>(b.corr?.r??-2)-(a.corr?.r??-2)||a.t.symbol.localeCompare(b.t.symbol));
  return [{t:center,corr:null},...nodes].map(({t,corr},i)=>{
    const a=(i-1)*Math.PI*2/nodes.length+angle;
    return {symbol:t.symbol,corr,x:i?Math.cos(a)*39.4:0,y:i?Math.sin(a)*35.3:0,positive:change(t.quote)>=0,
      size:6+Math.min(7,(t.activity??0)*2)};
  });
}
