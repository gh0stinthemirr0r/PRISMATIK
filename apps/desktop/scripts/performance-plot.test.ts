import { test } from "node:test";
import assert from "node:assert/strict";
import { displayIndices, realizedCurves, replayDrawdown } from "../src/lib/performancePlot.ts";
import type { RoundTrip } from "../src/lib/paperPerformance.ts";

const sample=(source:"logic"|"openai",netCents:number)=>({entry:{source},netCents} as RoundTrip);

test("per-entry curves are synchronized on closes and preserve independent peaks",()=>{
  const trades=[sample("logic",500),sample("openai",-200),sample("logic",-400),sample("openai",300)];
  assert.deepEqual(realizedCurves(trades,false).map(c=>c.values),[
    [0,500,300,-100,200],[0,500,500,100,100],[0,0,-200,-200,100],
  ]);
  assert.deepEqual(realizedCurves(trades,true).map(c=>c.values),[
    [0,0,-200,-600,-300],[0,0,0,-400,-400],[0,0,-200,-200,0],
  ]);
  assert.deepEqual(realizedCurves([],true),[]);
  assert.deepEqual(realizedCurves(trades.slice(0,1),false).map(c=>c.id),["logic"]);
});

test("historical drawdown uses the prior peak in wealth including the initial capital",()=>{
  assert.deepEqual(replayDrawdown([0,-2,25,0,50]),[0,-2,0,-20,0]);
});

test("journal display reduction retains extremal observations and both ends in order",()=>{
  const points=Array.from({length:50001},(_,i)=>i===412?110:i===414?-200:0);
  const indices=displayIndices(points,275);
  assert.ok(indices.length<=1100);
  assert.ok(indices.every((i,j)=>!j||indices[j-1]<i));
  assert.equal(indices.at(0),0);
  assert.equal(indices.at(-1),50000);
  assert.ok(indices.includes(412)&&indices.includes(414));
  assert.deepEqual(displayIndices([4],0),[0]);
});
