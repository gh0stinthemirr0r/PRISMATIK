import {compareStrategies, type StrategyResult} from "./strategy.ts";
import type {Bar,Market} from "./markets.ts";
import type {Surface} from "./surface.ts";

export const stepBps=5;
export function costSurface(bars:Bar[],interval:number,selected:StrategyResult["id"],market:Market="crypto"){
  const baseline=compareStrategies(bars,interval,0,market);
  const rule=baseline.rows.find(row=>row.id===selected);
  if(!rule||baseline.status!=="ready")return null;
  const test=bars.slice(baseline.trainBars,-1);
  const cols=test.length, rows=1+100/stepBps;
  const values:number[]=[];
  for(let row=0;row<rows;row++){
    const run=row?compareStrategies(bars,interval,row*stepBps,market):baseline;
    const result=run.rows.find(r=>r.id===selected);
    if(!result || result.series.length!==cols+1)return null;
    values.push(...result.series.slice(1));
  }
  const breaks=baseline.gapIndices.filter(i=>i>0);
  const surface:Surface={rows,cols,bars:test,values,breaks,min:Math.min(...values),max:Math.max(...values),metric:"Return"};
  // Fixed target positions do not depend on the fee. Each charged side scales
  // wealth by the same factor. Use a stable log/expm1 calculation near zero.
  const breakEven=rule.turnover&&rule.gross>0?-10000*Math.expm1(-Math.log1p(rule.gross/100)/rule.turnover):null;
  return {surface,rule,breakEven};
}
