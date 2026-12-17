import { lstat, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { homedir } from "node:os";
import {terminalBinary} from "./terminal-binary.ts";

// SourcePolicy uses an exclusive RFC3339 upper bound even for an operator's
// standing permission. Revocation withdraws the path used by the Rust reader.
export const standingUntil=Date.parse("9999-12-31T23:59:59Z");
export const krakenExecutable=terminalBinary("market_desk");
type Config={policy?:string;store?:string;managed?:boolean};
export function configuredKraken():Config{
  return {policy:process.env.PRISMATIK_KRAKEN_POLICY,store:process.env.PRISMATIK_MARKET_STORE};
}
// Diagnose local configuration only. The ingest binary separately verifies
// the complete policy at every acquisition. Never return paths or identity.
export async function krakenStatus({policy,store,managed}:Config,now=Date.now()){
  const built=await stat(krakenExecutable).then(s=>s.isFile(),()=>false);
  const result={built,store:!!store&&isAbsolute(store),until:0,from:0,managed:!!managed,standing:false};
  if(!policy||!isAbsolute(policy))return {...result,state:"missing"};
  try{
    const info=await stat(resolve(policy));
    if(!info.isFile()||info.size>8192)return {...result,state:"invalid"};
    const row=JSON.parse(await readFile(policy,"utf8"));
    const from=Date.parse(row.validFrom),until=Date.parse(row.validUntil);
    if(row.sourceId!=="kraken-spot-public"||row.acquisition!=="api"||row.retention!=="metadata_only"||
      row.redistribution!=="prohibited"||!Number.isSafeInteger(row.version)||row.version<1||
      !Number.isFinite(from)||!Number.isFinite(until)||from>=until)return {...result,state:"invalid"};
    return {...result,from,until,standing:!!managed&&until===standingUntil,state:now>=until?"expired":now<from?"early":"configured"};
  }catch(e){return {...result,state:(e as NodeJS.ErrnoException)?.code==="ENOENT"?"missing":"invalid"};}
}

// A local renewal is a separate, immutable review. Never change the external
// policy, accept terms, or infer approval from a saved switch or successful quote.
export function krakenReviews(root=join(homedir(),".prismatik","kraken"),external=configuredKraken(),clock=Date.now){
  const dir=join(root,"reviews");
  async function current():Promise<Config>{
    const files=await readdir(dir).catch(e=>{
      if(e.code==="ENOENT")return [];
      throw e;
    });
    const last=files.filter(name=>/^\d{13}\.(json|revoked)$/.test(name)).sort().at(-1);
    if(!last)return external;
    if(last.endsWith(".revoked"))return {managed:true,store:join(root,"observations")};
    const path=join(dir,last);
    // An operator can supersede a local renewal with a newly reviewed policy.
    const upstream=await krakenStatus(external,clock());
    if(upstream.state==="configured"&&upstream.from>Number(last.slice(0,13)))return external;
    return {policy:path,store:join(root,"observations"),managed:true};
  }
  async function approve(hours:number|"standing",expectedUntil:number){
    const now=clock();
    const currentStatus=await krakenStatus(await current(),now);
    if((hours!==24&&hours!=="standing")||expectedUntil!==currentStatus.until||
      !(["missing","expired"].includes(currentStatus.state)||
        (hours==="standing"&&currentStatus.managed&&!currentStatus.standing&&currentStatus.state==="configured")))throw Error("policy");
    const start=new Date(now).toISOString();
    const review={
      sourceId:"kraken-spot-public",version:Math.floor(now/1000),acquisition:"api",
      retention:"metadata_only",redistribution:"prohibited",termsOwner:"Local PRISMATIK operator",
      reviewReference:"Operator review of local Kraken public USD spot discovery, quotes and OHLC at "+start+
        (hours==="standing"?" until revoked":" for "+hours+" hours"),
      reviewedAt:start,validFrom:start,validUntil:new Date(hours==="standing"?standingUntil:now+hours*3600000).toISOString()
    };
    await mkdir(dir,{recursive:true,mode:0o700});
    for(const folder of [root,dir]){
      const info=await lstat(folder);
      if(!info.isDirectory()||info.isSymbolicLink())throw Error("policy");
    }
    const file=join(dir,now+".json");
    await writeFile(file,JSON.stringify(review)+"\n",{flag:"wx",mode:0o600});
    return krakenStatus(await current(),clock());
  }
  async function revoke(expectedFrom:number){
    const config=await current();
    if(!config.managed||config.policy!==join(dir,expectedFrom+".json"))throw Error("policy");
    await rename(config.policy,join(dir,expectedFrom+".revoked"));
    return krakenStatus(await current(),clock());
  }
  return {current,approve,revoke};
}
