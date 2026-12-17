import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { maxAge, type Snapshot } from "../src/lib/markets.ts";
import { outsideReview, runSweep, type ScanResult } from "../src/lib/scanFeed.ts";

function fakeClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return async (ms: number) => { t.mock.timers.tick(ms); await flush(); };
}

test("a slow provider never overlaps or catches up, and stopping suppresses a late result", async t => {
  const advance = fakeClock(t);
  const reads: { symbol: string; signal: AbortSignal; finish: (result: ScanResult) => void }[] = [];
  const results: [string, ScanResult][] = [], progress: (string | null)[] = [];
  const snapshot: Snapshot = {
    asset: "BTC", provider: "Kraken", interval: 5, retrievedAt: 1_800_000_000_000,
    bars: [], quotes: [], evidence: [],
  };
  const stop = runSweep("crypto", (asset, signal) =>
    new Promise(resolve => reads.push({ symbol: asset.symbol, signal, finish: resolve })),
    (asset, result) => results.push([asset.symbol, result]),
    asset => progress.push(asset?.symbol ?? null), 400);
  await advance(399);
  assert.equal(reads.length, 0);
  await advance(1);
  await advance(100_000);
  assert.deepEqual(reads.map(r => r.symbol), ["BTC"]);
  reads[0].finish(snapshot);
  await flush();
  await advance(2499);
  assert.equal(reads.length, 1);
  await advance(1);
  assert.equal(reads[1].symbol, "ETH");
  stop();
  assert.ok(reads[1].signal.aborted);
  reads[1].finish("busy");
  await advance(100_000);
  assert.deepEqual(results, [["BTC", snapshot]]);
  assert.deepEqual(progress, ["BTC", null, "ETH"]);
  assert.equal(reads.length, 2);
});

test("busy and transport failures back off, isolated bad bars resume normal pacing", async t => {
  const advance = fakeClock(t);
  const calls: string[] = [];
  const stop = runSweep("stocks", async asset => {
    calls.push(asset.symbol);
    if (calls.length === 1) return "busy";
    if (calls.length === 2) throw new Error("simulated outage");
    return "data";
  }, () => {}, () => {}, 100);
  await advance(100);
  await advance(2999);
  assert.deepEqual(calls, ["AAPL"]);
  await advance(1);
  await advance(5999);
  assert.deepEqual(calls, ["AAPL", "AAPL"]);
  await advance(1);
  await advance(2500);
  stop();
  await advance(60_000);
  assert.deepEqual(calls, ["AAPL", "AAPL", "MSFT", "NVDA"]);
});

test("stopping from an update cannot start an extra read with an aborted signal", async t => {
  const advance = fakeClock(t);
  let reads = 0;
  const stop = runSweep("crypto", async () => { reads++; return "data"; }, () => stop(), () => {}, 20);
  await advance(20);
  await advance(10_000);
  assert.equal(reads, 1);
});

test("source-wide errors stop the sweep until retry and invalidate every covered symbol", async t => {
  const advance = fakeClock(t);
  for (const issue of ["policy", "offline", "credentials", "denied", "entitlement", "missing"] as const) {
    const seen: string[] = [];
    let reads = 0;
    const stop = runSweep("stocks", async () => { reads++; return issue; },
      (asset, result) => { assert.equal(result, issue); seen.push(asset.symbol); }, () => {}, 50);
    await advance(50);
    await advance(120_000);
    assert.equal(reads, 1);
    assert.deepEqual(seen, ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"]);
    stop();
  }
  let started = false;
  const cancel = runSweep("crypto", async () => { started = true; return "data"; }, () => {}, () => {}, 100);
  cancel();
  await advance(200);
  assert.equal(started, false);
});

test("the guard uses the matching quote, event age and inclusive half-percent boundary", () => {
  const now = 1_800_000_000_000;
  const quote = { symbol: "BTC", open: 100, price: 100.5, low: 95, high: 102, volume: 1 };
  const data: Snapshot = {
    asset: "ETH", provider: "Kraken", interval: 5, retrievedAt: now, bars: [],
    evidence: [{ observedAt: now - 500, path: "", hash: "" }],
    quotes: [{ ...quote, symbol: "ETH", price: 101 }, quote],
  };
  const guard = () => outsideReview(data, "BTC", 100_000_000, now);
  assert.equal(guard(), false);
  quote.price = 99.5;
  assert.equal(guard(), false);
  quote.price = 99.499999;
  assert.equal(guard(), true);
  quote.price = 100;
  data.evidence[0].observedAt = now - maxAge;
  assert.equal(guard(), true);
  assert.equal(outsideReview(data, "SOL", 100_000_000, now), true);
  data.evidence[0].observedAt = now;
  data.asset = "AAPL";
  data.provider = "Alpaca IEX";
  data.quotes = [{ ...quote, symbol: "MSFT", eventTime: now - maxAge }];
  assert.equal(outsideReview(data, "MSFT", 100_000_000, now), true);
  data.quotes[0].eventTime = now + 1;
  assert.equal(outsideReview(data, "MSFT", 100_000_000, now), true);
});
