import { type ContextReading, type ContextProvider, contextProviders, isContextProvider, contextSchema } from "./context.ts";
import { maxAge, type Market } from "./markets.ts";

export const periods:Record<ContextProvider,number>={
  coingecko:5,coinbase:5,"alpha-vantage":120,finnhub:5,fred:60,"sec-edgar":120,cftc:360,gdelt:20,
  "gdelt-us-stocks":20,"gdelt-us-jobs":20,"gdelt-us-prices":20,"gdelt-us-energy":20,
  "gdelt-us-tech":20,"gdelt-us-trade":20,"gdelt-us-weather":20,
  "finnhub-news":15,"finnhub-crypto":15,"bls-cpi":360,"sec-filings":60
};
export type Readiness={built:boolean;offline:boolean;store:boolean;providers:Record<ContextProvider,{policy:boolean;credentials:boolean}>};
export type Check={at:number;issue?:string};
export type Reference={on:boolean;previousPeriod?:string;checking?:boolean;reading?:ContextReading;issue?:string;attempt:number;collector?:boolean;collectorUntil?:number};
export const venue=(id:string):Market|null=>id==="kraken"?"crypto":id==="alpaca"?"stocks":null;
export function readiness(input:unknown):Readiness|null{
  const info=input as Readiness;
  if(!info||![info.built,info.offline,info.store].every(v=>typeof v==="boolean")||
    !contextProviders.every(id=>{
      const row=info.providers?.[id];
      return typeof row?.policy==="boolean"&&typeof row?.credentials==="boolean";
    }))return null;
  return info;
}
export function missing(id:ContextProvider,info:Readiness|null){
  if(!info)return "Connector status unavailable";
  if(info.offline)return "Offline mode";
  if(!info.built)return "Build connector";
  if(!info.store)return "Set observation store";
  if(!info.providers[id].policy)return "Source policy needed";
  if(contextSchema[id].keyed&&!info.providers[id].credentials)return id==="sec-edgar"||id==="sec-filings"?"User-Agent needed":"Key needed";
  return "";
}
export function verified(id:string,now:number,market?:Check,ref?:Reference){
  if(!Number.isSafeInteger(now))return false;
  if(venue(id))return !!market&&!market.issue&&market.at>0&&now>=market.at&&now-market.at<maxAge;
  if(!isContextProvider(id)||ref?.issue||!ref?.reading||ref.reading.provider!==id)return false;
  const age=now-ref.reading.observedAt;
  return age>=0&&age<(ref.on||ref.collector?periods[id]*60000:maxAge);
}
export function formatReading(v:ContextReading){
  return (v.unit==="USD"?"$":"")+v.value.toLocaleString("en-US",{maximumFractionDigits:5})+
    (v.unit==="USD"?"":v.unit==="%"?"%":" "+v.unit);
}
