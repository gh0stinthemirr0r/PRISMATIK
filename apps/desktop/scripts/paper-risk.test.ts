import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeRisk, entryRiskBlock, parseRisk, riskRefresh, validRiskAccount, validRiskLimits,
  type PaperRisk, type PaperRiskLimits } from "../src/lib/paperRisk.ts";
import type { PaperAccount } from "../src/lib/paper.ts";

const limits: PaperRiskLimits = {
  maxEntryCents: 100_000, maxCostCents: 150_000, maxPositions: 3,
  dailyLossCents: 3_000, maxDrawdownCents: 10_000, halted: false,
};
const risk: PaperRisk = {
  limits, asOf: Date.UTC(2026, 8, 4), todayCents: -2_999, peakCents: 12_000,
  drawdownCents: 9_999, openCostCents: 50_000, changes: 1, updatedAt: Date.UTC(2026, 8, 3), blocked: "",
};

test("account policy uses a single bounded canonical header with no extra fields", () => {
  for (const value of ["1,1,1,0,0,0", "1000000,11000000,11,10000000,10000000,1", encodeRisk(limits)]) {
    assert.equal(encodeRisk(parseRisk(value)!), value);
  }
  for (const invalid of [undefined, null, 2, ["1,1,1,0,0,0"], "01,1,1,0,0,0", "0,1,1,0,0,0", "1,0,1,0,0,0",
    "1,1,0,0,0,0", "1,1,12,0,0,0", "1,1,1,1.5,0,0", "1,1,1,0,0,2", "1,1,1,0,0,-1",
    "1,1,1,0,0,1,0", "1000001,11000000,11,0,0,1", "1,11000001,1,0,0,1",
    "1,1,1,10000001,0,0", "1,1,1,0,10000001,0"]) {
    assert.equal(parseRisk(invalid), null);
  }
  for (const invalid of [Object.create(limits), {...limits, extra:1}, {...limits, halted:1}, {...limits, maxPositions:NaN},
    Object.defineProperty({...limits}, "maxEntryCents", {get() {throw new Error("getter invoked");}})]) {
    assert.equal(validRiskLimits(invalid), false);
  }
});

test("a full budget can meet a cap exactly, while realized loss limits block at equality", () => {
  assert.equal(entryRiskBlock(risk,100_000,2), "");
  assert.match(entryRiskBlock(risk,100_001,2), /entry limit/);
  assert.match(entryRiskBlock({...risk,openCostCents:50_001},100_000,2), /open cost/);
  assert.match(entryRiskBlock(risk,100,3), /position/);
  assert.match(entryRiskBlock({...risk,todayCents:-3_000},100,2), /Daily/);
  assert.match(entryRiskBlock({...risk,drawdownCents:10_000},100,2), /drawdown/);
  assert.match(entryRiskBlock({...risk,limits:{...limits,halted:true}},100,2), /paused/);
  assert.equal(entryRiskBlock({...risk,todayCents:-5_000,drawdownCents:15_000,
    limits:{...limits,dailyLossCents:0,maxDrawdownCents:0}},100,2), "");
  assert.ok(entryRiskBlock(risk,0,2));
  assert.ok(entryRiskBlock(risk,100,-1));
});

test("projection checks the UTC day, whole account cost and realized high water before editing", () => {
  const account: PaperAccount = {
    root:"0".repeat(64), count:3, history:[], cashCents:9_952_001, feesCents:45, realizedCents:2_001,
    positions:[{symbol:"BTC",priceMicros:1_000_000,quantity:1,costCents:50_000}],risk,
  };
  assert.ok(validRiskAccount(account));
  for(const invalid of [{asOf:risk.asOf+1}, {drawdownCents:10_000}, {updatedAt:null}, {openCostCents:1},
    {todayCents:NaN}, {blocked:"unexpected"}, {changes:100_000}, {limits:{...limits,halted:true}}]) {
    assert.equal(validRiskAccount({...account,risk:{...risk,...invalid}}),false);
  }
});

test("another tab's risk edit or fill updates active limits without overwriting a dirty draft", () => {
  const before = {
    root:"a".repeat(64), count:3, history:[], cashCents:9_952_001, feesCents:45, realizedCents:2_001,
    positions:[{symbol:"BTC",priceMicros:1_000_000,quantity:1,costCents:50_000}], risk,
  };
  const paused = {...before, root:"b".repeat(64), risk:{...risk, changes:2,
    limits:{...limits,halted:true}, blocked:"New paper entries are paused."}};
  const exit = {...before, root:"c".repeat(64), count:4, positions:[], cashCents:10_002_001, risk:{...risk,openCostCents:0}};
  assert.equal(riskRefresh(null, before, false), "apply");
  for (const next of [paused,exit]) {
    assert.equal(riskRefresh(before, next, false), "apply");
    assert.equal(riskRefresh(before, next, true), "review");
    assert.equal(riskRefresh(next, before, false), "ignore");
    assert.equal(riskRefresh(next, next, true), "ignore");
  }
  const tomorrow = {...before, risk:{...risk, asOf:risk.asOf + 86_400_000, todayCents:0}};
  assert.equal(riskRefresh(before, tomorrow, true), "preserve");
  assert.equal(riskRefresh(before, tomorrow, false), "apply");
  assert.equal(riskRefresh(tomorrow, before, true), "ignore");
  assert.equal(riskRefresh(paused, exit, true), "invalid");
  assert.equal(riskRefresh(before, {...before,risk:undefined}, false), "invalid");
  assert.equal(riskRefresh(before, {...before,risk:{...risk,limits:{...limits,maxPositions:5}}}, false), "invalid");
});
