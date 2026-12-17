import { test } from "node:test";
import assert from "node:assert/strict";
import { historyFor, latestReading, describeStatus, step, type Batch, type Collector } from "../src/lib/newsHistory.ts";

const bin=Date.UTC(2026,11,15,12);
const time=bin+step+60000;
function counts(observedAt=time):Batch {
  return {id:"gdelt",observedAt,hash:"a".repeat(64),bins:Array.from({length:9},(_,i)=>({
    at:bin-(8-i)*step,value:i===8?20:5,total:1000
  }))};
}
function tones(observedAt:number,value=-1.5):Batch{
  return {id:"gdelt-tone",observedAt,hash:"c".repeat(64),bins:[{at:bin,value}]};
}

test("a 24h retrieval contributes just one freshly observed event, with normalized momentum",()=>{
  const b=counts();
  const data=historyFor([b],"gdelt");
  assert.equal(data.points.length,9);
  assert.equal(data.events.length,1);
  assert.equal(data.events[0].observedAt,time);
  assert.equal(data.events[0].ratio,4);
  assert.ok(Math.abs(data.momentum!-37.5)<1e-10);
  assert.equal(data.events[0].momentum,data.momentum);
  assert.equal(historyFor([b],"gdelt",time-1).points.length,0);
  assert.equal(historyFor([b],"gdelt-us-stocks").events.length,0);
  assert.equal(historyFor([counts(time+4*step)],"gdelt").events.length,0);
});
test("later revisions preserve the earlier study and as-observed view",()=>{
  const first=counts(),revised=counts(time+50);
  revised.bins.at(-1)!.value=1;
  revised.hash="b".repeat(64);
  const ledger=[first,counts(time+25),revised];
  const early=historyFor(ledger,"gdelt",time+25);
  const current=historyFor(ledger,"gdelt");
  assert.equal(early.latest?.hits,20);
  assert.equal(early.latest?.observedAt,time);
  assert.equal(current.latest?.hits,1);
  assert.equal(current.revisions,1);
  assert.deepEqual(current.events,early.events);
  assert.equal(current.latest?.hash,revised.hash);
});
test("a gap prevents ungrounded silence, momentum and baseline claims",()=>{
  const b=counts();
  b.bins.splice(5,1);
  const report=historyFor([b],"gdelt");
  assert.equal(report.gaps,1);
  assert.equal(report.momentum,null);
  assert.equal(report.events.length,0);
  assert.equal(latestReading(b)?.coverage?.bins,2);
});
test("tone is joined only to exact covered intervals and starts a new clock on arrival",()=>{
  const b=counts();
  const report=historyFor([b,tones(time+20),tones(time+90,5)],"gdelt");
  assert.equal(report.latest?.tone?.value,5);
  assert.equal(report.events[0].tone,undefined);
  assert.equal(report.paired.length,1);
  assert.equal(report.paired[0].tone,-1.5);
  assert.equal(report.paired[0].observedAt,time+20);
  assert.equal(historyFor([tones(time-5),b],"gdelt").paired[0].observedAt,time);
  assert.equal(historyFor([b,tones(time+4*step)],"gdelt").paired.length,0);
  assert.equal(historyFor([b,tones(time+20)],"gdelt",time+19).scored,0);
  b.bins.at(-1)!.value=0;
  assert.equal(historyFor([b,tones(time+20)],"gdelt").paired.length,0);
});
test("one collection clock detects expired grants and lost heartbeats",()=>{
  const s:Collector={start:time,until:time+86400000,last:time,next:time+300000,attempts:1,failures:1,successes:0,source:"gdelt",status:"busy",heartbeat:time};
  assert.equal(describeStatus(s,time+100),"Rate limited");
  assert.equal(describeStatus(s,time+70000),"Collector unavailable");
  assert.equal(describeStatus(s,s.until),"Session expired");
  assert.equal(describeStatus({...s,status:"stopped"},time),"Stopped");
});
