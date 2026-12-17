import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { maxAge, type Snapshot } from "../src/lib/markets.ts";
import { evaluatePaper, type PaperRule, type PaperSignal } from "../src/lib/paperSignal.ts";
import type { RulePosition } from "../src/lib/strategy.ts";

// Fully synthetic bridge snapshots. No clock access, network or ledger.
const end = Date.parse("2026-08-04T16:00:00Z");
const now = end + 57_000;

function snapshot(iex = false, interval = 5, observed = now): Snapshot {
  const symbols = iex ? ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"] : ["BTC", "ETH", "SOL", "LINK", "AVAX"];
  const asset = symbols[1]; // Ensure we select by symbol, regardless of quote order.
  const start = new Date(observed - 7 * 86_400_000).toISOString().slice(0, 10);
  const timeframe = interval === 60 ? "1Hour" : interval + "Min";
  const paths = iex ? [
    "/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA,TSLA,SPY,QQQ&feed=iex",
    `/v2/stocks/bars?symbols=MSFT&timeframe=${timeframe}&limit=180&sort=desc&feed=iex&adjustment=raw&start=${start}`,
  ] : [
    "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD",
    `/0/public/OHLC?pair=ETHUSD&interval=${interval}`,
  ];
  const bars = Array.from({ length: 22 }, (_, i) => ({
    time: end / 1000 + (i - 21) * interval * 60,
    open: 100, close: 100, high: 100, low: 100, volume: 1,
  }));
  Object.assign(bars[20], { high: 120, close: 120 });
  return {
    provider: iex ? "Alpaca IEX" : "Kraken", asset, interval, bars, retrievedAt: observed,
    evidence: paths.map((path, i) => ({ path, hash: "ac".repeat(32), observedAt: observed - (i ? 0 : 500) })),
    quotes: symbols.map(symbol => ({
      symbol, price: symbol === asset ? 113.1234567 : 100, open: 100, high: 150, low: 70, volume: 1,
      ...(iex ? { eventTime: observed - 1300 } : {}),
    })),
  };
}

function blocked(result: PaperSignal) {
  assert.equal(result.status, "blocked");
  assert.equal(result.action, "wait");
  assert.ok(result.reason);
  assert.equal(result.closeAt, 0);
  assert.equal(result.expiresAt, 0);
  assert.equal(result.priceMicros, 0);
  assert.deepEqual(result.rows, []);
}

describe("paper simulation signals", () => {
  it("admits both compatible entry pairs and all three distinct exit pairs", () => {
    function votes(position: RulePosition, previous: number, count: number, close: number) {
      const data = snapshot();
      const set = (i: number, price: number) =>
        Object.assign(data.bars[i], { low: price, high: price, open: price, close: price });
      for (let i = 20 - count; i < 20; i++) set(i, previous);
      set(20, close);
      const signal = evaluatePaper(data, now, position, "consensus");
      assert.equal(signal.action, position === "flat" ? "buy" : "sell");
      return signal.rows.filter(row => row.state !== position).map(row => row.id);
    }
    assert.deepEqual(votes("flat", 100, 0, 110), ["trend", "breakout"]);
    assert.deepEqual(votes("flat", 120, 4, 70), ["trend", "reversion"]);
    assert.deepEqual(votes("long", 100, 0, 90), ["trend", "breakout"]);
    assert.deepEqual(votes("long", 100, 0, 100), ["trend", "reversion"]);
    assert.deepEqual(votes("long", 120, 10, 115), ["breakout", "reversion"]);
  });

  it("requires a fresh IEX trade after the completed hourly bar even across scheduled breaks", () => {
    const data = snapshot(true, 60);
    const starts = ["2026-07-30", "2026-07-31", "2026-08-03", "2026-08-04"]
      .flatMap(day => Array.from({length: 7}, (_, i) => Date.parse(day + "T13:00:00Z") / 1000 + i * 3600))
      .filter(time => time * 1000 <= end).slice(-22);
    data.bars.forEach((bar, i) => bar.time = starts[i]);
    assert.equal(evaluatePaper(data, now, "flat", "consensus").action, "buy");
    data.quotes[1].eventTime = now - maxAge;
    blocked(evaluatePaper(data, now, "flat", "consensus"));
    data.quotes[1].eventTime = end - 1;
    blocked(evaluatePaper(data, now, "flat", "consensus"));
  });

  it("only counts strategy votes, uses the ledger position and prices the selected symbol", () => {
    for (const iex of [false, true]) {
      const data = snapshot(iex);
      const before = structuredClone(data);
      const result = evaluatePaper(data, now, "flat", "consensus");
      assert.deepEqual(data, before);
      assert.equal(result.status, "ready", result.reason);
      assert.equal(result.action, "buy");
      assert.equal(result.priceMicros, 113_123_457);
      assert.equal(result.closeAt, end);
      assert.deepEqual(result.rows.map(r => [r.id, r.state]), [
        ["trend", "long"], ["breakout", "long"], ["reversion", "flat"],
      ]);
      assert.match(result.reason, /2 of 3/);
      assert.equal(evaluatePaper(data, now, "long", "consensus").action, "wait");
      assert.equal(evaluatePaper(data, now, "flat", "breakout").action, "buy");
      assert.equal(evaluatePaper(data, now, "flat", "reversion").action, "wait");
      Object.assign(data.bars[20], { high: 100, low: 80, close: 80 });
      const split = evaluatePaper(data, now, "flat", "consensus");
      assert.equal(split.action, "wait");
      assert.match(split.reason, /1 of 3/);
      assert.equal(evaluatePaper(data, now, "long", "consensus").action, "sell");
      assert.equal(evaluatePaper(data, now, "long", "trend").action, "sell");
      assert.equal(evaluatePaper(data, now, "flat", "reversion").action, "buy");
    }
  });

  it("distinguishes an unchanged position from an unavailable decision", () => {
    const data = snapshot();
    data.bars[20].high = data.bars[20].close = 100;
    for (const position of ["flat", "long"] as const) {
      const reading = evaluatePaper(data, now, position, "breakout");
      assert.equal(reading.status, "ready");
      assert.equal(reading.action, "wait");
      const breakout = reading.rows.find(r => r.id === "breakout")!;
      assert.equal(breakout.state, position);
      assert.equal(breakout.comparison, position === "long" ? ">=" : ">");
    }
    for (const rule of ["hold", "other", undefined]) {
      blocked(evaluatePaper(data, now, "flat", rule as PaperRule));
    }
    blocked(evaluatePaper(data, now, "short" as RulePosition, "trend"));
  });

  it("never uses a provisional close, a quote or an unrelated ticker in a rule calculation", () => {
    for (const iex of [false, true]) {
      const data = snapshot(iex);
      const before = evaluatePaper(data, now, "flat", "trend");
      Object.assign(data.bars[21], { low: 1, close: 1 });
      data.quotes[0].price = 80;
      assert.deepEqual(evaluatePaper(data, now, "flat", "trend"), before);
      data.quotes[1].price = 99;
      assert.deepEqual(evaluatePaper(data, now, "flat", "trend"), { ...before, priceMicros: 99_000_000 });
      if (iex) {
        data.bars.pop();
        assert.equal(evaluatePaper(data, now, "flat", "trend").closeAt, end);
      }
    }
  });

  it("requires a fresh IEX event for this symbol even with fresh evidence and recent peer trades", () => {
    const data = snapshot(true);
    data.quotes[0].eventTime = now - 86_400_000;
    data.quotes[1].eventTime = now - maxAge + 1;
    const valid = evaluatePaper(data, now, "flat", "consensus");
    assert.equal(valid.status, "ready", valid.reason);
    assert.equal(valid.expiresAt, now + 1);
    for (const time of [now - maxAge, now - 86_400_000, now, undefined]) {
      data.quotes[1].eventTime = time;
      blocked(evaluatePaper(data, now, "flat", "consensus"));
    }
  });

  it("rejects a price predating the completed bar, including an observation spanning a boundary", () => {
    const data = snapshot(true, 5, end + 600);
    data.quotes[1].eventTime = end - 1;
    blocked(evaluatePaper(data, data.retrievedAt, "flat", "trend"));
    data.quotes[1].eventTime = end;
    assert.equal(evaluatePaper(data, data.retrievedAt, "flat", "trend").status, "ready");
    const crossed = snapshot(false, 5, end + 300);
    blocked(evaluatePaper(crossed, crossed.retrievedAt, "flat", "trend"));
  });

  it("expires at the first stale input or the next expected bar, whichever comes first", () => {
    for (const iex of [false, true]) {
      for (const interval of [1, 5, 15, 60]) {
        const data = snapshot(iex, interval);
        const quoteAt = iex ? data.quotes[1].eventTime! : data.evidence[0].observedAt;
        const cutoff = Math.min(quoteAt + maxAge, end + interval * 60_000);
        const result = evaluatePaper(data, now, "flat", "trend");
        assert.equal(result.status, "ready", result.reason);
        assert.equal(result.expiresAt, cutoff);
        assert.deepEqual(evaluatePaper(data, cutoff - 1, "flat", "trend"), result);
        blocked(evaluatePaper(data, cutoff, "flat", "trend"));
        blocked(evaluatePaper(data, now - 1, "flat", "trend"));
      }
    }
  });

  it("fails closed for broken provenance, bad intervals, gaps, price overflow and invalid clocks", () => {
    const bad: ((s: Snapshot) => void)[] = [
      s => { s.evidence[1].hash = ""; },
      s => { s.evidence[0].observedAt = now - maxAge; },
      s => { s.evidence[1].path += "&extra=1"; },
      s => { s.quotes[1].price = 0.0000001; },
      s => { s.quotes[1].price = 10_000_000_000; },
      s => { s.quotes.splice(1, 1); },
      s => { s.bars.shift(); },
      s => { s.bars[0].time -= 300; },
      s => { s.interval = 2; },
    ];
    for (const edit of bad) {
      const data = snapshot(true);
      edit(data);
      blocked(evaluatePaper(data, now, "long", "breakout"));
    }
    blocked(evaluatePaper(snapshot(), NaN, "flat", "trend"));
  });
});
