import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { maxAge, type Bar, type Snapshot } from "../src/lib/markets.ts";
import { compareStrategies, contiguousBars, monitorRules, type StrategyReport, type StrategyResult } from "../src/lib/strategy.ts";
import {costSurface,stepBps} from "../src/lib/costSurface.ts";

// Synthetic fixtures only. A 65-bar input has 32 warm-up bars, 32 scored
// bars and one omitted tail bar. All times are Unix seconds.
function bars(count = 65, interval = 5): Bar[] {
  return Array.from({ length: count }, (_, i) => ({
    time: 1_800_000_000 + i * interval * 60,
    open: 100, close: 100, low: 100, high: 100, volume: 1,
  }));
}

function price(bar: Bar, open: number, close: number) {
  Object.assign(bar, { open, close, low: Math.min(open, close), high: Math.max(open, close) });
}

function row(report: StrategyReport, id: StrategyResult["id"]) {
  assert.equal(report.status, "ready", report.reason);
  const match = report.rows.find(r => r.id === id);
  assert.ok(match);
  return match;
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `Expected ${expected}, received ${actual}`);
}

function snapshot(iex = false, history = bars(22), observed = history.at(-1)!.time * 1000 + 12_000, interval = 5): Snapshot {
  const start = new Date(observed - 7 * 86_400_000).toISOString().slice(0, 10);
  const symbols = iex ? ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"] : ["BTC", "ETH", "SOL", "LINK", "AVAX"];
  const paths = iex ? [
    "/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA,TSLA,SPY,QQQ&feed=iex",
    `/v2/stocks/bars?symbols=AAPL&timeframe=${interval === 60 ? "1Hour" : interval + "Min"}&limit=180&sort=desc&feed=iex&adjustment=raw&start=${start}`,
  ] : [
    "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD",
    "/0/public/OHLC?pair=XBTUSD&interval=5",
  ];
  return {
    provider: iex ? "Alpaca IEX" : "Kraken", interval, asset: symbols[0],
    retrievedAt: observed, bars: history,
    evidence: paths.map((path, i) => ({ path, hash: "ab".repeat(32), observedAt: observed - (i ? 0 : 500) })),
    quotes: symbols.map(symbol => ({
      symbol, price: 100, open: 100, high: 100, low: 100, volume: 1,
      ...(iex ? { eventTime: observed - 1000 } : {}),
    })),
  };
}

describe("US stock session continuity", () => {
  const seconds = (date: string) => Date.parse(date + ":00Z") / 1000;
  const adjacent = (from: string, to: string, interval = 60) =>
    contiguousBars(seconds(from), seconds(to), interval, "stocks");
  function session(start: string, interval: number, count: number) {
    return bars(count, interval).map((bar, i) => ({ ...bar, time: seconds(start) + i * interval * 60 }));
  }

  it("bridges the announced closures and both sides of DST without trusting every overnight gap", () => {
    assert.ok(adjacent("2026-03-06T20:00", "2026-03-09T13:00")); // Clock-hour buckets over DST.
    assert.ok(adjacent("2026-10-30T19:30", "2026-11-02T14:30")); // Open-aligned hourly.
    assert.ok(adjacent("2026-11-25T20:45", "2026-11-27T14:30", 15));
    assert.ok(adjacent("2026-11-27T17:45", "2026-11-30T14:30", 15)); // 13:00 ET close.
    assert.ok(adjacent("2027-06-17T19:00", "2027-06-21T13:00")); // Observed Juneteenth.
    assert.ok(adjacent("2028-07-03T16:00", "2028-07-05T13:00"));
    assert.ok(adjacent("2026-08-04T20:00", "2026-08-05T12:00")); // After-hours to pre-market.
    assert.equal(adjacent("2026-08-04T19:00", "2026-08-06T13:00"), false); // Whole session lost.
    assert.equal(adjacent("2026-08-04T18:00", "2026-08-05T12:00"), false); // Last core hour absent.
    assert.equal(adjacent("2026-08-04T20:00", "2026-08-05T14:00"), false); // Opening hour absent.
    assert.equal(adjacent("2026-08-04T19:00", "2026-08-05T13:30"), false); // Changed grid.
    assert.equal(adjacent("2026-08-04T20:00", "2026-08-04T22:00"), false); // Sparse late bars.
    assert.equal(adjacent("2026-11-26T20:00", "2026-11-27T14:00"), false); // Holiday endpoint.
    assert.equal(adjacent("2029-01-02T20:00", "2029-01-03T14:00"), false); // Unpublished calendar.
    assert.equal(contiguousBars(seconds("2026-08-04T19:00"), seconds("2026-08-05T13:00"), 60), false);
  });

  it("uses 21 observed hourly bars over a weekend without reducing the historical comparison minimum", () => {
    const history = [
      ...["04", "05", "06"].flatMap(d => session("2026-03-" + d + "T14:00", 60, 7)),
      ...session("2026-03-09T13:00", 60, 2),
    ];
    const data = snapshot(true, history, undefined, 60);
    const report = monitorRules(data, data.retrievedAt);
    assert.equal(report.status, "ready", report.reason);
    assert.equal(report.closeAt, seconds("2026-03-09T14:00") * 1000);
    assert.equal(monitorRules(data, data.evidence[0].observedAt + maxAge).status, "stale");
    const study = compareStrategies(history, 60, 5, "stocks");
    assert.equal(study.status, "insufficient");
    assert.match(study.reason, /64.*15 minutes/);
    data.bars.splice(11, 1);
    assert.equal(monitorRules(data, data.retrievedAt).status, "insufficient");
  });

  it("keeps 15-minute indicator history through a short session and distinguishes stale from missing", () => {
    const history = [
      ...session("2026-12-23T14:30", 15, 26), ...session("2026-12-24T14:30", 15, 14),
      ...session("2026-12-28T14:30", 15, 5),
    ];
    const data = snapshot(true, history, undefined, 15);
    assert.equal(monitorRules(data, data.retrievedAt).status, "ready");
    for (const [at, reason] of [
      ["2026-12-24T18:15", /Outside scheduled/], ["2026-12-25T15:30", /Outside scheduled/],
      ["2026-12-28T15:30", /Waiting for the latest/],
    ] as const) {
      const ms = seconds(at) * 1000;
      const stale = monitorRules(snapshot(true, history.slice(0, 40), ms, 15), ms);
      assert.equal(stale.status, "stale");
      assert.match(stale.reason, reason);
    }
    data.bars.splice(39, 1); // Missing final quarter-hour of Christmas Eve.
    assert.equal(monitorRules(data, data.retrievedAt).status, "insufficient");
  });

  it("carries held returns through scheduled breaks and resets only on missing trading time", () => {
    const history = ["03", "04", "05", "06"].flatMap(d => session("2026-08-" + d + "T13:30", 15, 26));
    for (const bar of history.slice(52)) price(bar, 110, 110);
    const report = compareStrategies(history, 15, 0, "stocks");
    near(row(report, "hold").gross, 10);
    assert.equal(report.gaps, 0);
    assert.equal(report.eligibleBars, report.testBars);
    const sweep = costSurface(history, 15, "hold", "stocks");
    assert.ok(sweep);
    assert.deepEqual(sweep.surface.breaks, []);
    assert.deepEqual(sweep.surface.values.slice(0, report.testBars), row(report, "hold").series.slice(1));
    history.splice(52, 1);
    const after = compareStrategies(history, 15, 0, "stocks");
    assert.equal(after.gaps, 1);
    assert.deepEqual(after.gapIndices, [52 - after.trainBars]);
    assert.equal(row(after, "hold").gross, 0);
    assert.deepEqual(costSurface(history, 15, "hold", "stocks")?.surface.breaks, after.gapIndices);
  });
});

describe("monitorRules", () => {
  it("uses one completed window without changing inputs or reading a provisional price", () => {
    for (const iex of [false, true]) {
      const data = snapshot(iex);
      const before = structuredClone(data);
      const report = monitorRules(data, data.retrievedAt);
      assert.deepEqual(data, before);
      assert.equal(report.status, "ready");
      assert.equal(report.position, "flat");
      assert.equal(report.openAt, data.bars[20].time * 1000);
      assert.equal(report.closeAt, data.bars[21].time * 1000);
      assert.equal(report.observedAt, data.retrievedAt);
      assert.deepEqual(report.rows.map(r => r.state), ["long", "flat", "flat", "flat"]);
      price(data.bars[21], 100, 1234);
      assert.deepEqual(monitorRules(data, data.retrievedAt), report);
      const long = monitorRules(data, data.retrievedAt, "long");
      assert.deepEqual(long.rows.map(r => r.state), ["long", "flat", "long", "flat"]);
      assert.equal(long.rows[2].comparison, ">=");
    }
  });

  it("requires an IEX tail to have closed before the history request and handles boundary races", () => {
    const data = snapshot(true);
    data.bars.pop();
    const end = (data.bars.at(-1)!.time + 300) * 1000;
    const report = monitorRules(data, data.retrievedAt);
    assert.equal(report.status, "ready");
    assert.equal(report.closeAt, end);
    const crossed = snapshot(true, data.bars, end + 200);
    assert.equal(monitorRules(crossed, end + 200).status, "stale");
    const stale = snapshot(true, data.bars, end + 86_400_000);
    assert.equal(monitorRules(stale, stale.retrievedAt).status, "stale");
    for (const iex of [false, true]) {
      const current = snapshot(iex, bars(22), end + 299_999);
      assert.equal(monitorRules(current, end + 299_999).status, "ready");
      // Passing the next boundary cannot turn the old in-progress snapshot into a final bar.
      assert.equal(monitorRules(current, end + 300_000).status, "stale");
    }
  });

  it("rejects bad evidence, future observations, stale quotes and malformed bars without fallback", () => {
    const data = snapshot();
    assert.equal(monitorRules(data, NaN).status, "invalid");
    assert.equal(monitorRules(data, data.retrievedAt - 1).status, "stale");
    assert.equal(monitorRules(data, data.evidence[0].observedAt + maxAge).status, "stale");
    for (const bad of [
      (s: Snapshot) => { s.bars[20].close = Infinity; },
      (s: Snapshot) => { s.evidence[1].hash = ""; },
      (s: Snapshot) => { s.asset = "OTHER"; },
      (s: Snapshot) => { s.bars[20].time = s.bars[19].time; },
      (s: Snapshot) => { s.retrievedAt += 1; },
    ]) {
      const copy = structuredClone(data);
      bad(copy);
      const result = monitorRules(copy, copy.retrievedAt);
      assert.equal(result.status, "invalid");
      assert.deepEqual(result.rows, []);
      assert.equal(result.closeAt, null);
    }
  });

  it("requires 21 trailing uninterrupted bars even when an earlier test window was eligible", () => {
    const short = snapshot(false, bars(21));
    assert.equal(monitorRules(short, short.retrievedAt).status, "insufficient");
    const history = bars(120);
    for (const bar of history.slice(114)) bar.time += 86_400;
    const data = snapshot(true, history);
    assert.equal(compareStrategies(history, 5).status, "ready");
    assert.equal(monitorRules(data, data.retrievedAt).status, "insufficient");
    for (const bar of history.slice(119)) bar.time += 86_400;
    const after = snapshot(true, history);
    assert.equal(monitorRules(after, after.retrievedAt).status, "stale");
  });

  it("shares the same threshold measurements and next-open logic with the simulation", () => {
    const history = bars();
    price(history[31], 100, 120);
    const data = snapshot(false, history.slice(0, 33));
    const report = monitorRules(data, data.retrievedAt);
    assert.deepEqual(report.rows.map(r => r.state), ["long", "long", "long", "flat"]);
    near(report.rows[1].value, 104);
    near(report.rows[1].threshold!, 101);
    assert.equal(report.rows[2].value, 120);
    assert.equal(report.rows[2].threshold, 100);
    const test = compareStrategies(history, 5, 10);
    for (const m of report.rows) near(row(test, m.id).series[1], m.state === "long" ? -0.1 : 0);
    price(history[31], 100, 80);
    const low = monitorRules(data, data.retrievedAt);
    assert.equal(low.rows[3].state, "long");
    near(low.rows[3].threshold!, 99 - 1.5 * Math.sqrt(19));
    const long = monitorRules(data, data.retrievedAt, "long");
    assert.equal(long.rows[2].state, "flat");
    assert.equal(long.rows[3].threshold, 99);
  });

  it("treats equal moving averages and a close exactly on the lower band as ties", () => {
    const history = bars();
    // Both averages are 100. Their normalized means differ by one floating-point unit.
    [94, 97, 103, 106].forEach((v, i) => price(history[28 + i], v, v));
    const data = snapshot(false, history.slice(0, 33));
    assert.equal(monitorRules(data, data.retrievedAt).rows[1].state, "flat");
    assert.equal(row(compareStrategies(history, 5, 10), "trend").series[1], 0);
    // 20-bar population mean 100, standard deviation 2, last close 97.
    [103, 97, 103, 97, 103, 97, 102, 98, 103, 97].forEach((v, i) => price(history[22 + i], v, v));
    const band = monitorRules(data, data.retrievedAt).rows[3];
    near(band.threshold!, 97);
    assert.equal(band.state, "flat");
    assert.equal(row(compareStrategies(history, 5, 10), "reversion").series[1], 0);
    price(history[31], 96.99999, 96.99999);
    assert.equal(monitorRules(data, data.retrievedAt).rows[3].state, "long");
  });

  it("blocks an apparent unanimous exit caused by an SMA rounding tie", () => {
    const data = snapshot();
    price(data.bars[20], 100, 100 - 1e-13);
    const report = monitorRules(data, data.retrievedAt, "long");
    assert.equal(report.status, "invalid");
    assert.match(report.reason, /precision/);
    assert.deepEqual(report.rows, []);
    price(data.bars[20], 100, 100 - 1e-6);
    assert.equal(monitorRules(data, data.retrievedAt, "long").status, "ready");
  });
});

describe("cost surface",()=>{
  it("matches each fee sweep to the equity curve and solves the zero-return crossing",()=>{
    const sample=bars();
    price(sample[63],100,101);
    price(sample[64],101,95);
    const model=costSurface(sample,5,"hold");
    assert.ok(model?.breakEven);
    near(row(compareStrategies(sample,5,model.breakEven),"hold").net,0);
    const grid=model.surface;
    assert.equal(grid.rows,21);
    assert.equal(grid.bars.at(-1)?.time,sample[63].time);
    for(let i=0;i<grid.rows;i++){
      const curve=row(compareStrategies(sample,5,i*stepBps),"hold").series;
      assert.deepEqual(grid.values.slice(i*grid.cols,(i+1)*grid.cols),curve.slice(1));
    }
  });
  it("doesn't imply a positive cost margin on a flat or insufficient sample",()=>{
    assert.equal(costSurface(bars(),5,"trend")?.breakEven,null);
    assert.equal(costSurface(bars(),5,"hold")?.breakEven,null);
    assert.equal(costSurface(bars(20),5,"hold"),null);
  });
});

describe("compareStrategies", () => {
  it("scores only the held-out half in fixed order and ignores even a malformed provisional bar", () => {
    for (const [count, interval] of [[180, 1], [240, 5], [180, 15], [240, 60]]) {
      const data = bars(count, interval);
      const copy = structuredClone(data);
      const report = compareStrategies(data, interval);
      assert.deepEqual(data, copy);
      assert.equal(report.status, "ready");
      assert.equal(report.costBps, 5);
      assert.equal(report.trainBars, count / 2 - 1);
      assert.equal(report.testBars, count / 2);
      assert.equal(report.start, data[report.trainBars].time);
      assert.equal(report.end, data[count - 2].time);
      assert.deepEqual(report.rows.map(r => r.id), ["hold", "trend", "breakout", "reversion"]);
      for (const r of report.rows) {
        assert.equal(r.series.length, report.testBars + 1);
        assert.equal(r.series[0], 0);
        assert.equal(r.series.at(-1), r.net);
      }
      data[count - 1].time = NaN;
      data[count - 1].close = Infinity;
      assert.deepEqual(compareStrategies(data, interval), report);
    }
  });

  it("charges one side per transition, including the terminal exit, without churn on flat prices", () => {
    const report = compareStrategies(bars(), 5, 100);
    const hold = row(report, "hold");
    assert.equal(hold.gross, 0);
    near(hold.series[1], -1);
    near(hold.series[31], -1);
    near(hold.net, -1.99);
    near(hold.drawdown, 1.99);
    assert.deepEqual([hold.trades, hold.turnover, hold.exposure], [1, 2, 100]);
    for (const r of report.rows.slice(1)) {
      assert.deepEqual([r.trades, r.turnover, r.exposure, r.drawdown, r.net], [0, 0, 0, 0, 0]);
    }
  });

  it("uses the last warm-up close for SMA decisions without earning any pre-entry move", () => {
    const data = bars();
    for (const b of data.slice(0, 32)) b.high = 500;
    data[31].close = 110;
    price(data[32], 200, 220);
    const report = compareStrategies(data, 5, 0);
    near(row(report, "trend").series[1], 10);
    assert.equal(row(report, "breakout").series[1], 0);
  });

  it("enters and exits a breakout at the following opens, including moves while still long", () => {
    const data = bars();
    price(data[32], 100, 120);
    price(data[33], 200, 180);
    price(data[34], 90, 85);
    price(data[35], 80, 100);
    const result = row(compareStrategies(data, 5, 0), "breakout");
    assert.equal(result.series[1], 0);
    near(result.series[2], -10);
    near(result.series[3], -57.5);
    near(result.series[4], -60);
    near(result.net, -60);
    assert.equal(result.trades, 1);
    assert.equal(result.exposure, 100 * 2 / 32);
  });

  it("keeps a mean reversion position until a close reaches the rolling mean", () => {
    const data = bars();
    price(data[31], 100, 80);
    price(data[32], 80, 90);
    price(data[33], 88, 100);
    price(data[34], 104, 150);
    const result = row(compareStrategies(data, 5, 0), "reversion");
    near(result.series[1], 12.5);
    near(result.series[2], 25);
    near(result.series[3], 30);
    assert.equal(result.exposure, 100 * 2 / 32);
  });

  it("reports peak-to-trough loss at closes even when the series later recovers", () => {
    const data = bars();
    price(data[32], 100, 115);
    price(data[33], 115, 92);
    for (const b of data.slice(34)) price(b, 130, 130);
    const hold = row(compareStrategies(data, 5, 0), "hold");
    near(hold.net, 30);
    near(hold.drawdown, 20);
  });

  it("resets only upon observing a gap, skips its return and rebuilds all lookbacks", () => {
    const data = bars();
    const before = row(compareStrategies(data, 5, 10), "hold");
    for (const b of data.slice(40)) {
      b.time += 3 * 86_400;
      price(b, 10_000, 10_000);
    }
    const report = compareStrategies(data, 5, 10);
    const hold = row(report, "hold");
    assert.equal(report.gaps, 1);
    assert.equal(report.eligibleBars, 11);
    assert.equal(hold.exposure, 100 * 11 / 32);
    assert.equal(hold.gross, 0);
    assert.equal(hold.trades, 2);
    assert.equal(hold.turnover, 4);
    assert.deepEqual(hold.series.slice(0, 9), before.series.slice(0, 9));
    near(hold.series[9], 100 * (0.999 ** 2 - 1));
    near(hold.series[29], 100 * (0.999 ** 2 - 1));
    near(hold.series[30], 100 * (0.999 ** 3 - 1));
    near(hold.net, 100 * (0.999 ** 4 - 1));
    assert.equal(row(report, "breakout").trades, 0);
  });

  it("blocks stale signals across the split and reports insufficient contiguous history", () => {
    const data = bars();
    price(data[31], 100, 120);
    for (const b of data.slice(32)) b.time += 86_400;
    const report = compareStrategies(data, 5);
    assert.equal(report.gaps, 1);
    assert.equal(report.eligibleBars, 11);
    assert.equal(row(report, "trend").trades, 0);
    for (const b of data.slice(48)) b.time += 86_400;
    const fragmented = compareStrategies(data, 5);
    assert.equal(fragmented.status, "insufficient");
    assert.equal(fragmented.eligibleBars, 0);
    assert.deepEqual(fragmented.rows, []);
  });

  it("never revises a scored prefix when later prices change", () => {
    const data = bars(180);
    data.forEach((b, i) => price(b, 100 + i % 12, 100 + (i + 1) % 12));
    const before = compareStrategies(data, 5, 2.5);
    assert.equal(before.status, "ready");
    const free = compareStrategies(data, 5, 0);
    for (const r of before.rows) {
      const reference = row(free, r.id);
      assert.equal(reference.turnover, r.turnover);
      assert.equal(reference.net, r.gross);
      near(r.net, (100 + r.gross) * (1 - 2.5 / 10_000) ** r.turnover - 100);
    }
    for (let cutoff = 90; cutoff < 178; cutoff++) {
      const edited = structuredClone(data);
      for (const b of edited.slice(cutoff)) price(b, 250, 300);
      const after = compareStrategies(edited, 5, 2.5);
      for (const r of before.rows) {
        const end = cutoff - before.trainBars + 1;
        assert.deepEqual(row(after, r.id).series.slice(0, end), r.series.slice(0, end));
      }
    }
  });

  it("fails closed on short histories, invalid costs, bad bars and overflow", () => {
    for (const count of [0, 1, 64]) assert.equal(compareStrategies(bars(count), 5).status, "insufficient");
    for (const cost of [-1, 101, NaN, Infinity]) assert.equal(compareStrategies(bars(), 5, cost).status, "invalid");
    for (const interval of [0, -1, NaN]) assert.equal(compareStrategies(bars(), interval).status, "invalid");
    for (const invalid of [
      { close: Infinity }, { open: NaN }, { volume: -1 }, { low: 0 }, { high: 99 },
      { time: 1_800_000_000 }, { open: 1e-300, low: 1e-300, close: 1e300, high: 1e300 },
    ]) {
      const data = bars();
      Object.assign(data[32], invalid);
      const report = compareStrategies(data, 5);
      assert.equal(report.status, "invalid");
      assert.ok(report.reason);
      assert.deepEqual(report.rows, []);
    }
  });
});
