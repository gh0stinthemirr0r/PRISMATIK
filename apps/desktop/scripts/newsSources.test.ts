import assert from "node:assert/strict";
import { test } from "node:test";
import { compareSources, sourceFile, scope, type Source } from "../src/lib/newsSources.ts";
import { priceFile, sourceReactions } from "../src/lib/newsReactions.ts";
import { newsReliability } from "../src/lib/newsReliability.ts";

const hour=3600000, minute=60000, start=Date.parse("2026-11-12T16:00:00Z");
const iso=(ms:number)=>new Date(ms).toISOString().slice(0,19)+"Z";
const encode=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v)).buffer;
const feed=(ms:number,value=3,source:Source="finnhub-crypto")=>({
  source,value,observedAt:ms,asOf:iso(Math.floor(ms/hour)*hour-hour),
});
const gdelt=(ms:number,value=8)=>({source:"gdelt",observedAt:ms,value,
  asOf:iso(Math.floor(ms/(15*minute))*15*minute-15*minute),
  coverage:{total:100,priorHits:24,priorTotal:800,bins:8,minutes:15}});
const read=async (rows:unknown[]) => (await sourceFile(encode(rows),start+1000*hour)).readings;

test("only preceding other-family activity enters a frozen event",async()=>{
  const rows=await read([feed(start),gdelt(start+1),feed(start+2,0),gdelt(start+15*minute+1)]);
  const report=compareSources(rows,"gdelt","gdelt",start+hour);
  assert.deepEqual(report.events.map(e=>e.activity),["multiple","unknown"]);
  assert.equal(report.events[0].peers[0].reading.value,3);
  assert.equal(report.timeline[2].state,"revision");
  assert.deepEqual(compareSources(rows,"gdelt","gdelt",start+1).events,report.events.slice(0,1));
  assert.equal(compareSources(rows,"gdelt","finnhub-crypto",start+hour).events.length,1);
  assert.equal(compareSources(rows,"gdelt-us-stocks","gdelt-us-stocks",start+hour).timeline.length,0);
  assert.ok(!scope("gdelt").includes("sec-filings"));
});

test("zero hits count as observed quiet, missing and expired coverage stay unknown", async()=>{
  for(const [ago,expected] of [[hour,"single"],[hour+1,"unknown"]] as const){
    const rows=await read([feed(start-ago,0),gdelt(start)]);
    assert.equal(compareSources(rows,"gdelt","gdelt",start).events[0].activity,expected);
  }
  const rows=await read([feed(start),gdelt(start+1)]);
  rows[0].observedAt=start+1;
  assert.equal(compareSources(rows,"gdelt","gdelt",start+1).events[0].activity,"unknown");
});

test("CPI and 8-K events require a recently observed prior period and ignore repeat checks",async()=>{
  for(const [source,prior,next] of [["bls-cpi","2026-09-01","2026-10-01"],["sec-filings","2026-10-19","2026-11-12"]] as const){
    const row=(asOf:string,observedAt:number)=>({source,observedAt,value:1,asOf});
    const rows=await read([row(prior,start-hour),feed(start-1,2,"finnhub-news"),row(next,start),row(next,start+hour)]);
    const report=compareSources(rows,"gdelt-us-prices",source,start+hour);
    assert.equal(report.events.length,1);
    assert.equal(report.events[0].observedAt,start);
    assert.equal(report.events[0].activity,"multiple");
    const old=await read([row(prior,start-24*hour),row(next,start)]);
    assert.equal(compareSources(old,"gdelt-us-stocks",source,start).events.length,0);
  }
});

test("normalized imports reject hidden fields, malformed clocks, duplicates and wrong units",async()=>{
  const row=feed(start);
  for(const bad of [
    {...row,headline:"no"}, {...row,source:"finnhub"}, {...row,value:0.1}, {...row,value:1001},
    {...row,asOf:iso(start)}, {...row,observedAt:start+hour}, {...row,source:"sec-filings",asOf:"2020-01-01"},
    {...row,source:"bls-cpi",asOf:"2026-11-01"},{...row,source:"bls-cpi",asOf:"2026-09-02"},
    {...gdelt(start),coverage:undefined},{...gdelt(start),value:101}
  ])await assert.rejects(sourceFile(encode([bad]),start));
  await assert.rejects(read([row,row]));
  await assert.rejects(sourceFile(encode([row]),start-1));
  await assert.rejects(sourceFile(new TextEncoder().encode(JSON.stringify([row]).replace('"value":3','"value":0,"value":3')).buffer,start));
});

test("reaction windows start after receipt with both news and price clocks enforced",async()=>{
  const rows=await read([gdelt(start-1),feed(start)]);
  const report=compareSources(rows,"gdelt","finnhub-crypto",start+hour);
  const prices=await priceFile(encode([start-15*minute,start+15*minute].map(time=>({
    symbol:"BTC",time,observedAt:time+15*minute,open:100,close:101,
  }))),start+hour);
  const run=(cutoff:number)=>sourceReactions([],report.events,"finnhub-crypto",cutoff,15,[prices]).rows.find(r=>r.asset.symbol==="BTC")!;
  assert.equal(run(start+30*minute-1).stats.count,0);
  const result=run(start+30*minute);
  assert.equal(result.stats.count,1);
  assert.equal(result.samples[0].after.start,start+15*minute);
  assert.equal(result.samples[0].before?.observedAt,start);
});

test("end-to-end offline study scores mixed activity chronologically with no future prices",async()=>{
  const events=[],bars=[];
  for(let i=0;i<96;i++){
    const at=start+i*hour;
    events.push(feed(at,i%2),gdelt(at+1000));
    for(const time of [at-15*minute,at+15*minute]){
      bars.push({symbol:"BTC",time,observedAt:time+15*minute,open:100,close:time<at?(i%4<2?100:101):i%3?101:100});
    }
  }
  const end=start+96*hour;
  const report=compareSources(await read(events),"gdelt","gdelt",end);
  const prices=await priceFile(encode(bars),end);
  const row=sourceReactions([],report.events,"gdelt",end,15,[prices]).rows.find(r=>r.asset.symbol==="BTC")!;
  const results=newsReliability(row.samples.map(s=>({
    observedAt:s.event.observedAt,resolvedAt:s.after.observedAt,move:s.after.change,
    before:s.before?.change,confirmed:"activity" in s.event&&s.event.activity==="multiple"
  })),15);
  assert.equal(results.status,"ready");
  assert.equal(results.samples.all.n,56);
  assert.equal(results.samples.multiple?.n,28);
  assert.equal(results.samples.one?.n,28);
});
