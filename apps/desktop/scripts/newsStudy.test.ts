import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { advanceStudy, attention, emptyStudy, minimumGroup, summarize, type Study } from "../src/lib/newsStudy.ts";
import type { ContextReading } from "../src/lib/context.ts";
import type { Snapshot } from "../src/lib/markets.ts";

const minute = 60_000;
const hour = 60 * minute;
const epoch = Date.parse("2026-08-03T12:00:00Z");
const stamp = (at: number) => new Date(at).toISOString().slice(0, 19) + "Z";
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, a + " != " + b);

// Synthetic inputs for the pure functions only. A topic baseline of 10 / 1,000
// requires 10 hits out of 500 articles to reach the twofold threshold.
function news(bin = epoch, hits = 10): ContextReading {
  return {
    provider: "gdelt", metric: "Bitcoin news mentions", unit: "articles", value: hits,
    observedAt: bin + 16 * minute, asOf: stamp(bin), hash: "a".repeat(64),
    coverage: { total: 500, priorHits: 10, priorTotal: 1000, bins: 8, minutes: 15 },
  };
}

function sweep(at: number, btc = 20_000): Snapshot {
  // The selected ETH bars and ticker retrieval finish after the BTC observation.
  // Neither the selected instrument nor a candle close may substitute for BTC.
  const retrievedAt = at + 250;
  const range = { low: 1, high: 40_000, open: 100, volume: 40 };
  return {
    provider: "Kraken", asset: "ETH", interval: 1, retrievedAt,
    evidence: [
      { path: "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD", observedAt: at, hash: "b".repeat(64) },
      { path: "/0/public/OHLC?pair=ETHUSD&interval=1", observedAt: retrievedAt, hash: "c".repeat(64) },
    ],
    quotes: ["ETH", "BTC", "SOL", "LINK", "AVAX"].map(symbol => ({
      ...range, symbol, price: symbol === "BTC" ? btc : 75,
    })),
    bars: [{ ...range, time: Math.floor(retrievedAt / minute) * 60, close: 150 }],
  };
}

function capture(state: Study, reading: ContextReading | undefined, data: Snapshot, now = data.retrievedAt) {
  return advanceStudy(state, reading, data, now);
}

function begin(state: Study, i: number, elevated: boolean) {
  const reading = news(epoch + i * 2 * hour, elevated ? 10 : 5);
  return capture(state, reading, sweep(reading.observedAt + 1000));
}

function finish(state: Study, price: number, late = 0) {
  assert.ok(state.pending);
  return capture(state, undefined, sweep(state.pending.due + late, price));
}

describe("GDELT attention", () => {
  it("normalizes shares against the pooled prior denominator, including the exact 2× boundary", () => {
    const reading = news();
    assert.deepEqual(attention(reading, reading.observedAt), { bin: epoch, ratio: 2, elevated: true });
    near(attention(news(epoch, 9), reading.observedAt)!.ratio, 1.8);
    assert.equal(attention(news(epoch, 9), reading.observedAt)!.elevated, false);
    assert.deepEqual(attention(news(epoch, 0), reading.observedAt), { bin: epoch, ratio: 0, elevated: false });
    // More absolute mentions can still represent *less* relative attention.
    const wider = { ...reading, value: 20, coverage: { ...reading.coverage!, total: 4000 } };
    assert.deepEqual(attention(wider, reading.observedAt), { bin: epoch, ratio: .5, elevated: false });
  });

  it("honors bin alignment, completion at ingestion, availability and both independent age cutoffs", () => {
    const r = news();
    const close = epoch + 15 * minute;
    assert.equal(attention({ ...r, observedAt: close - 1 }, close + 3000), null);
    assert.ok(attention({ ...r, observedAt: close }, close));
    assert.equal(attention({ ...r, asOf: stamp(epoch + 1000) }, r.observedAt), null);
    assert.equal(attention({ ...r, asOf: "invalid" }, r.observedAt), null);
    assert.equal(attention(r, r.observedAt - 1), null);
    assert.ok(attention(r, r.observedAt + 20 * minute - 1));
    assert.equal(attention(r, r.observedAt + 20 * minute), null);
    const delayed = { ...r, observedAt: epoch + hour - minute };
    assert.ok(attention(delayed, epoch + hour));
    assert.equal(attention(delayed, epoch + hour + 1), null);
    assert.equal(attention(r, NaN), null);
  });

  it("requires a usable GDELT baseline and sufficient history", () => {
    const r = news();
    for (const input of [undefined, { ...r, provider: "fred" }, { ...r, coverage: undefined },
      { ...r, value: -1 }, { ...r, value: Infinity }]) assert.equal(attention(input, r.observedAt), null);
    for (const invalid of [{ bins: 7 }, { priorHits: 9 }, { total: 9 }, { priorTotal: 9 }, { minutes: 60 }]) {
      assert.equal(attention({ ...r, coverage: { ...r.coverage!, ...invalid } }, r.observedAt), null);
    }
  });
});

describe("Prospective BTC labels", () => {
  it("starts strictly after ingestion on the BTC watchlist observation, preserving both evidence hashes", () => {
    const r = news();
    const state = emptyStudy();
    for (const t of [r.observedAt - 1, r.observedAt]) {
      assert.deepEqual(capture(state, r, sweep(t)), state);
    }
    const at = r.observedAt + 1;
    const data = sweep(at);
    const next = capture(state, r, data);
    assert.deepEqual(state, emptyStudy());
    assert.equal(next.pending?.hash, r.hash);
    assert.equal(next.pending?.observed, r.observedAt);
    assert.deepEqual(next.pending?.start, { at, price: 20_000, hash: data.evidence[0].hash });
    assert.equal(next.pending?.due, at + hour);
    assert.equal(next.lastAt, at);
    assert.equal(next.lastBin, epoch);
    assert.deepEqual(capture(next, r, data), next);
    assert.deepEqual(capture({ ...state, lastBin: epoch }, r, data), { ...state, lastBin: epoch });
    assert.deepEqual(capture({ ...state, lastAt: at }, r, data), { ...state, lastAt: at });
  });

  it("rejects unavailable, stale, invalid or future tickers without using a bar as a fallback", () => {
    const r = news();
    const state = emptyStudy();
    const at = r.observedAt + 100;
    const data = sweep(at);
    assert.ok(capture(state, r, data, at + 44_999).pending);
    for (const t of [at - 1, data.retrievedAt - 1, at + 45_000, NaN]) {
      assert.deepEqual(capture(state, r, data, t), state);
    }
    for (const bad of [
      { ...data, provider: "Alpaca IEX" }, { ...data, evidence: [] },
      { ...data, quotes: data.quotes.filter(q => q.symbol !== "BTC") },
      sweep(at, 0), sweep(at, -1), sweep(at, NaN), sweep(at, Infinity),
    ]) assert.deepEqual(capture(state, r, bad), state);
    assert.deepEqual(capture(state, r, sweep(r.observedAt + 20 * minute)), state);
  });

  it("labels ±0.5% inclusively and treats smaller absolute moves as misses", () => {
    const start = begin(emptyStudy(), 0, true);
    for (const [price, hit] of [[20_100, true], [19_900, true], [20_099.99, false], [19_900.01, false], [20_000, false]] as const) {
      const data = sweep(start.pending!.due, price);
      data.evidence[0].hash = "d".repeat(64);
      const labeled = capture(start, undefined, data);
      assert.equal(labeled.results.length, 1);
      assert.equal(labeled.results[0].hit, hit);
      near(labeled.results[0].move, price / 20_000 - 1);
      assert.deepEqual(labeled.results[0].end, { at: start.pending!.due, price, hash: "d".repeat(64) });
      assert.equal(labeled.pending, undefined);
      assert.equal(labeled.missed, 0);
      assert.deepEqual(capture(labeled, undefined, data), labeled);
    }
    assert.equal(start.results.length, 0);
  });

  it("includes an exact half-percent change in decimal USD without rounding up a smaller move", () => {
    const r = news();
    const state = capture(emptyStudy(), r, sweep(r.observedAt+1, 80040));
    assert.equal(finish(state,80440.2).results[0].hit,true);
    assert.equal(finish(state,80440.19999).results[0].hit,false);
  });

  it("waits for the first fresh horizon mark and never overlaps or backfills a late result", () => {
    const state = begin(emptyStudy(), 0, true);
    const due = state.pending!.due;
    const newer = news(epoch + hour);
    assert.deepEqual(capture(state, newer, sweep(due - 1)), state);
    assert.deepEqual(capture(state, newer, sweep(due), due + 45_000), state);
    const last = capture(state, newer, sweep(due + minute));
    assert.equal(last.results.length, 1);
    assert.equal(last.pending, undefined);
    assert.deepEqual(capture(last, newer, sweep(due + minute)), last);
    const late = finish(state, 20_400, minute + 1);
    assert.equal(late.missed, 1);
    assert.equal(late.pending, undefined);
    assert.deepEqual(late.results, []);
    assert.deepEqual(capture(late, undefined, sweep(due + 1)), late);
    assert.deepEqual(summarize(late), { groups: [{ n: 0, hits: 0 }, { n: 0, hits: 0 }], scored: 0, scores: null });
  });
});

describe("Frozen prospective estimates", () => {
  function warmup() {
    let study = emptyStudy();
    // Twenty ordinary observations with 4 hits, then 20 elevated with 15.
    // The final elevated label satisfies the threshold only after it resolves.
    for (let i = 0; i < 40; i++) {
      const pending = begin(study, i, i >= 20);
      assert.ok(pending.pending);
      assert.equal(pending.pending.forecast, null);
      study = finish(pending, i < 4 || (i >= 20 && i < 35) ? 20_200 : 20_000);
    }
    return study;
  }

  it("requires 20 resolved outcomes in each group and freezes estimates before the next label", () => {
    assert.equal(minimumGroup, 20);
    const prior = warmup();
    assert.deepEqual(summarize(prior), { groups: [{ n: 20, hits: 4 }, { n: 20, hits: 15 }], scored: 0, scores: null });
    const state = begin(prior, 40, false);
    const expected = { conditional: 5 / 22, unconditional: 20 / 42 };
    assert.deepEqual(state.pending?.forecast, expected);
    assert.equal(summarize(state).scored, 0);
    for (const price of [20_000, 20_200]) {
      const ended = finish(state, price);
      assert.deepEqual(ended.results.at(-1)?.forecast, expected);
      assert.equal(summarize(ended).scored, 1);
    }
    assert.deepEqual(state.pending?.forecast, expected);
    assert.equal(summarize(finish(state, 20_200, minute + 1)).scored, 0);
  });

  it("compares conditional and pooled Brier scores only over previously forecast trials", () => {
    const first = finish(begin(warmup(), 40, false), 20_200);
    const second = begin(first, 41, true);
    assert.deepEqual(second.pending?.forecast, { conditional: 16 / 22, unconditional: 21 / 43 });
    const report = summarize(finish(second, 20_000));
    assert.equal(report.scored, 2);
    assert.deepEqual(report.groups, [{ n: 21, hits: 5 }, { n: 21, hits: 15 }]);
    assert.ok(report.scores);
    near(report.scores.conditional, ((1 - 5 / 22) ** 2 + (16 / 22) ** 2) / 2);
    near(report.scores.unconditional, ((1 - 20 / 42) ** 2 + (21 / 43) ** 2) / 2);
  });

  it("evicts the oldest outcomes and stops estimating when a group falls below the minimum", () => {
    let study = warmup();
    for (let i = 40; i < 257; i++) study = finish(begin(study, i, true), 20_000);
    assert.equal(study.results.length, 256);
    assert.equal(study.results[0].bin, epoch + 2 * hour);
    assert.equal(summarize(study).groups[0].n, 19);
    assert.equal(begin(study, 257, false).pending?.forecast, null);
  });
});

