import type { RoundTrip } from "./paperPerformance.ts";

export type Curve={id:string;label:string;values:number[];ink:string};

// Every line shares the same exit index. A method's realized P&L stays flat
// through the other method's exits. No interpolation across calendar time.
export function realizedCurves(trades:readonly RoundTrip[],drawdown:boolean):Curve[]{
  const choices=[
    {id:"all",label:"Combined",ink:"var(--color-text-primary)"},
    {id:"logic",label:"Defined rules",ink:"var(--color-chart-secondary)"},
    {id:"openai",label:"OpenAI",ink:"var(--color-brand-primary)"},
  ];
  const methods=new Set(trades.map(t=>t.entry.source));
  return choices.filter(c=>c.id==="all"?methods.size===2:trades.some(t=>t.entry.source===c.id)).map(c=>{
    let total=0,peak=0;
    const values=[0];
    for(const t of trades){
      if(c.id==="all"||c.id===t.entry.source)total+=t.netCents;
      peak=Math.max(total,peak);
      values.push(drawdown?total-peak:total);
    }
    return {...c,values};
  });
}

// A long journal should not generate 100,000 SVG segments on each resize.
// Keep the first, last and both extrema in each bucket in original order.
// Inspection and statistics always use the complete arrays.
export function displayIndices(values:readonly number[],pixels:number):number[]{
  const step=Math.max(1,Math.ceil(values.length/Math.max(1,Math.floor(pixels))));
  if(step<=4)return values.map((_,i)=>i);
  const result:number[]=[];
  for(let start=0;start<values.length;start+=step){
    const end=Math.min(start+step,values.length)-1;
    let low=start,high=start;
    for(let i=start+1;i<=end;i++){
      if(values[i]<values[low])low=i;
      if(values[i]>values[high])high=i;
    }
    result.push(start);
    for(const index of [Math.min(low,high),Math.max(low,high),end]){
      if(result.at(-1)!==index)result.push(index);
    }
  }
  return result;
}

export function replayDrawdown(values:readonly number[]):number[]{
  let peak=0;
  return values.map(v=>{
    peak=Math.max(peak,v);
    return (v-peak)/(100+peak)*100;
  });
}
