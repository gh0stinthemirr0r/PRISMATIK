import type { Bar } from "./markets";

export type Metric = "Return" | "Volume" | "Range";
export type Surface = {
  rows:number; cols:number; bars:Bar[]; values:number[];
  min:number; max:number; metric:Metric; breaks:number[];
};

// Each vertex is a trailing statistic at the close of a specific observed bar.
// The x axis counts observations (it does not interpolate across closed sessions).
export function buildSurface(data:Bar[], metric:Metric, interval:number):Surface|null {
  if (!Array.isArray(data) || data.length<4 || !Number.isSafeInteger(interval) || interval<=0) return null;
  const step=interval*60;
  const rows=Math.min(24,Math.floor(data.length/2));
  const cols=Math.min(96,data.length-rows);
  const offset=data.length-cols;
  const values:number[]=[];
  const breaks:number[]=[];
  // Validate the lookback as well as the visible bars before computing any metric.
  for(let i=0;i<data.length;i++){
    const bar=data[i];
    if(!bar || !Number.isSafeInteger(bar.time) || bar.time<0 ||
       ![bar.open,bar.high,bar.low,bar.close,bar.volume].every(Number.isFinite) ||
       bar.low<=0 || bar.low>Math.min(bar.open,bar.close) ||
       bar.high<Math.max(bar.open,bar.close) || bar.volume<0) return null;
    if(i===0) continue;
    const gap=bar.time-data[i-1].time;
    if(gap<step) return null;
    if(i>offset && gap>step) breaks.push(i-offset);
  }
  for(let depth=1;depth<=rows;depth++){
    for(let i=offset;i<data.length;i++){
      const before=data[i-depth].close;
      if(metric==="Return") values.push(100*(data[i].close/before-1));
      else if(metric==="Volume"){
        let sum=0;
        for(let k=0;k<depth;k++) sum+=data[i-k].volume;
        values.push(sum/depth);
      }else{
        let low=data[i].low,high=data[i].high;
        for(let k=1;k<depth;k++){low=Math.min(low,data[i-k].low);high=Math.max(high,data[i-k].high);}
        values.push(100*(high/low-1));
      }
    }
  }
  if(!values.every(Number.isFinite))return null;
  return {cols, rows, values, bars:data.slice(offset), metric, breaks,
    min:Math.min(...values), max:Math.max(...values)};
}
