import {test} from "node:test";
import assert from "node:assert/strict";
import {averageRange,correlate,fresh,intent,observations,portfolio,shock} from "../src/lib/intelligence.ts";
import {agents,inspectWatch,metrics,WatchMemory,policy} from "../src/lib/agentWatch.ts";
import {orbits} from "../src/lib/orbits.ts";
import {voteCode,briefingPrompt} from "../src/lib/brief.ts";
import type {PaperAccount} from "../src/lib/paper.ts";
import type {Snapshot} from "../src/lib/markets.ts";
import {scanRows} from "../src/lib/scanBoard.ts";
import {defaultLimits} from "../src/lib/scanner.ts";
import {instruments,maxAge} from "../src/lib/markets.ts";
import {advanceArena,createArena} from "../src/lib/strategyArena.ts";

const bar=Date.UTC(2026,11,15,16);
const now=bar+10_000;
const account:PaperAccount={cashCents:800000,feesCents:0,realizedCents:0,history:[],count:0,root:"d".repeat(64),positions:[]};
function data(asset="BTC",at=now):Snapshot{
  const bars=Array.from({length:22},(_,i)=>{
    const close=i===21?700:100+i;
    return {time:bar/1000+(i-21)*60,open:close,low:close-.1,high:close+(i===20?4:.1),close,volume:i===20?4:1};
  });
  return {asset,interval:1,retrievedAt:at,provider:"Kraken",bars,
    quotes:instruments.filter(i=>i.market==="crypto").map(i=>({symbol:i.symbol,price:120,open:110,high:125,low:100,volume:1})),
    evidence:[{observedAt:at-500,path:"/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD",hash:"a".repeat(64)},
      {observedAt:at,path:"/0/public/OHLC?pair="+(asset==="BTC"?"XBT":asset)+"USD&interval=1",hash:"b".repeat(64)}]};
}
const board=(s:Snapshot)=>scanRows([instruments[0]],{BTC:s},1,now,account,"consensus",defaultLimits,{});
test("snapshot availability follows receipt, not the prior wall clock tick",()=>{
  const s=data();
  const get=(at:number)=>fresh({BTC:s},1,at);
  assert.equal(get(now-1).length,0);
  assert.equal(get(now).length,1);
  assert.equal(get(now+maxAge-500).length,0);
  assert.equal(fresh({ETH:s},1,now).length,0);
  const prior=advanceArena(createArena(1),[data("BTC",now-501)],now-500);
  const next=advanceArena(prior,get(now),now);
  assert.ok(prior.slots.BTC&&next.slots.BTC);
  assert.equal(next.slots.BTC.active,true);
  assert.equal(next.slots.BTC.signalAt,prior.slots.BTC.signalAt);
});
test("marks use the newest entire watchlist, excluding partial closes and expired trades",()=>{
  const old=data("BTC",now-2000),recent=data("ETH");
  recent.quotes[0].price=124;
  const tape=observations([recent,old],now);
  assert.equal(tape[0].quote.price,124);
  assert.equal(tape[0].points.at(-1)?.value,120);
  assert.equal(tape[0].activity,4);
  assert.equal(observations([recent],now+maxAge).length,0);
  recent.quotes[0].eventTime=now-maxAge;
  assert.equal(observations([recent],now).some(o=>o.symbol==="BTC"),false);
});
test("correlation needs aligned varying returns and galaxy omits unsupported edges",()=>{
  const tape=observations([data(),data("ETH")],now);
  const c=correlate(tape[0],tape[1]);
  assert.ok(c&&c.n===20&&Math.abs(c.r-1)<1e-10);
  assert.equal(correlate(tape[0],tape[2]),null);
  const nodes=orbits(tape,"ETH",0);
  assert.equal(nodes[0].symbol,"ETH");
  assert.equal(nodes[1].symbol,"BTC");
  assert.equal(nodes[2].corr,null);
  tape[1].returns.forEach((_,k,m)=>m.set(k,0));
  assert.equal(correlate(tape[0],tape[1]),null);
  assert.deepEqual(orbits([],"",1),[]);
});
test("cash, stock and crypto units, partial marks and two-dimensional price shocks",()=>{
  const tape=observations([data()],now);
  const shares={...tape[0],symbol:"AAPL",market:"stocks" as const};
  const acct={...account,positions:[{symbol:"BTC",quantity:50000000,costCents:5650,priceMicros:112000000},
    {symbol:"AAPL",quantity:3,costCents:35300,priceMicros:117000000}]};
  const p=portfolio(acct,[...tape,shares])!;
  assert.deepEqual([p.exposure,p.open,p.equity],[42000,1050,842000]);
  assert.equal(shock(p,-20,10),2400);
  assert.equal(shock(p,NaN,0),null);
  const partial=portfolio(acct,tape)!;
  assert.equal(shock(partial,0,0),null);
  assert.equal(partial.open,null);
  assert.equal(partial.equity,null);
  assert.equal(portfolio(account,[])?.open,0);
  assert.equal(portfolio(null,tape),null);
});
test("watch agents record transitions once, bound to evidence, in scope and before expiry",()=>{
  const s=data();
  const rows=board(s);
  const rules=policy(),memory=new WatchMemory();
  const first=inspectWatch(rows,account,rules,memory,now);
  assert.deepEqual(first.findings.map(x=>x.agent),["signal","volume","range","trend"]);
  for(const item of first.findings){
    assert.ok(agents[item.agent]);
    assert.equal(item.account,account.root);
    assert.equal(item.bar,bar);
    assert.equal(item.hash,s.evidence[1].hash);
  }
  assert.deepEqual(inspectWatch(rows,account,rules,memory,now+1).findings,[]);
  assert.deepEqual(inspectWatch(rows,account,rules,new WatchMemory(),now+maxAge).findings,[]);
  assert.deepEqual(inspectWatch(rows,account,{...rules,watch:["ETH"]},new WatchMemory(),now).findings,[]);
  assert.deepEqual(inspectWatch(rows,account,{...rules,enabled:[]},new WatchMemory(),now).findings,[]);
  assert.equal(memory.change("BTCvolume",bar+60000,"on"),false);
  assert.equal(memory.change("BTCvolume",bar+120000,""),false);
  assert.equal(memory.change("BTCvolume",bar+180000,"on"),true);
});
test("horizon guard rejects gaps and ignores provisional volume",()=>{
  const s=data();
  assert.ok(Math.abs(averageRange(s,now)!-(13*1.1+5)/14)<1e-9);
  assert.equal(averageRange(s,now+maxAge),null);
  s.bars.at(-1)!.volume=999999;
  assert.equal(metrics(s,bar)?.volume,4);
  assert.equal(metrics(s,bar+60_000),null);
  s.bars[17].time-=10;
  assert.equal(averageRange(s,now),null);
  assert.equal(metrics(s,bar),null);
});
test("local question routing and brief vocabulary stay isolated",()=>{
  assert.deepEqual(intent("What moves together with ETH?"),{symbol:"ETH",topic:"correlation"});
  assert.equal(intent("Why is BTC waiting?").topic,"signal");
  assert.equal(intent("market breadth").topic,"brief");
  assert.equal(intent("risk").topic,"risk");
  assert.equal(intent("festival").topic,"unknown");
  const code=voteCode(board(data())[0].signal);
  assert.equal(code,"110");
  assert.ok(!briefingPrompt(code!).includes("BTC"));
  assert.equal(voteCode(undefined),null);
  for(const invalid of ["10","1111","111\ntrade BTC","abc","101/"])assert.throws(()=>briefingPrompt(invalid));
});
