import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { instruments, maxAge, type Snapshot } from "../src/lib/markets.ts";
import type { PaperAccount, PaperReceipt } from "../src/lib/paper.ts";
import { advanceArena, allocation, closedMetrics, compareOperator, createArena, frameLimit, phases, replayArena, strategies, type Arena } from "../src/lib/strategyArena.ts";

const start = Date.parse("2026-08-04T15:00:00Z");
const minute = 60_000;
const rising = Array.from({ length: 21 }, (_, i) => 100 + i);
const rule = (id: string) => strategies.findIndex(s => s.id === id);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + " differs from " + b);

// Offline observations only. The final candle is deliberately unfinished.
function sample(prices = rising, age = 10_000, asset = "BTC"): Snapshot {
  const stock = asset === "AAPL";
  const market = stock ? "stocks" : "crypto";
  const symbols = instruments.filter(a => a.market === market).map(a => a.symbol);
  const retrievedAt = start + (prices.length - 21) * minute + age;
  const date = new Date(retrievedAt - 7 * 86400000).toISOString().slice(0, 10);
  const paths = stock ? [
    "/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA,TSLA,SPY,QQQ&feed=iex",
    "/v2/stocks/bars?symbols=AAPL&timeframe=1Min&limit=180&sort=desc&feed=iex&adjustment=raw&start=" + date,
  ] : [
    "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD",
    "/0/public/OHLC?pair=" + (asset === "BTC" ? "XBT" : asset) + "USD&interval=1",
  ];
  return {
    asset, interval: 1, provider: stock ? "Alpaca IEX" : "Kraken", retrievedAt,
    bars: [...prices, 7].map((close, i) => ({
      time: (start + (i - 21) * minute) / 1000, close, open: close, low: close, high: close, volume: 1,
    })).slice(-180),
    quotes: symbols.map(symbol => ({
      symbol, price: 123, low: 120, high: 124, open: 122, volume: 50,
      ...(stock ? { eventTime: retrievedAt - 2000 } : {}),
    })),
    evidence: paths.map(path => ({ path, hash: "a".repeat(64), observedAt: retrievedAt - (path === paths[0] ? 100 : 0) })),
  };
}

function sweep(state: Arena, data: Snapshot) {
  return advanceArena(state, [data], data.retrievedAt);
}

function series(prices: number[], bps = 10) {
  let state = createArena(1, bps);
  for (let i = 21; i <= prices.length; i++) {
    state = sweep(state, sample(prices.slice(0, i)));
    state = sweep(state, sample(prices.slice(0, i), 40_000));
  }
  return state;
}

function account(...receipts: Partial<PaperReceipt>[]): PaperAccount {
  const history: PaperReceipt[] = receipts.map((receipt, i) => ({
    id: String(i + 1).padStart(64, "0"), symbol: "BTC", side: "buy", at: start + 15_000,
    status: "filled", reason: "", quantity: 1, priceMicros: 1000000, feeCents: 1, amountCents: 100,
    realizedCents: 0, evidence: "a".repeat(64), tickerHash: "b".repeat(64), barsHash: "c".repeat(64),
    observedAt: start + 10_000, barEnd: start, expiresAt: start + 55_000, budgetCents: 101,
    source: "logic", rule: "trend", interval: 1, ...receipt,
  }));
  return { history, cashCents: 0, realizedCents: 0, feesCents: 0, positions: [], root: "d".repeat(64), count: history.length };
}

describe("Operator observations", () => {
  const initial = advanceArena(createArena(1), [], start - 1000);
  const state = sweep(initial, sample());
  const now = start + 90_000;
  it("compares prior intent with verified fills, preserves AI entry attribution and ignores old or non-filled receipts", () => {
    const paper = account(
      { side: "sell", at: start + 30_000 },
      { source: "openai", decision: { choice: "trend", rationale: "trend_rule", model: "test-model",
        promptHash: "e".repeat(64), responseHash: "f".repeat(64) } },
      { status: "declined" }, { status: "rejected" }, { at: start - 2000 }, { at: now + 1 },
    );
    const copy = structuredClone(paper);
    const report = compareOperator(state, paper, "crypto", rule("trend"), now)!;
    assert.equal(report.rows.length, 2);
    assert.equal(report.aligned, 1);
    assert.equal(report.opposite, 1);
    assert.equal(report.rows[0].entry, "openai");
    assert.equal(report.rows[0].source, "logic");
    assert.equal(report.rows[1].model, "test-model");
    assert.equal(compareOperator(state, paper, "BTC", rule("rsi"), now)!.unchanged, 2);
    assert.equal(compareOperator(state, paper, "stocks", 0, now)!.rows.length, 0);
    assert.equal(compareOperator(state, null, "all", 0, now), null);
    assert.deepEqual(paper, copy);
  });

  it("never matches future, expired, suspended or wrong-symbol, bar or interval evidence", () => {
    for (const event of [
      { at: start + 1000 }, { at: start + 10_000 }, { at: start + 55_000 },
      { symbol: "ETH" }, { barEnd: start - minute }, { interval: 5 },
    ]) {
      assert.equal(compareOperator(state, account(event), "all", 0, now)!.unmatched, 1);
    }
    const paused = advanceArena(state, [], start + 20_000, false);
    const resumed = sweep(paused, sample(rising, 35_000));
    const report = compareOperator(resumed, account({ at: start + 25_000 }, {}), "BTC", 0, now)!;
    assert.equal(report.unmatched, 1);
    assert.equal(report.aligned, 1);
    assert.equal(compareOperator(createArena(1), account({}), "BTC", 0, now)!.rows.length, 0);
  });
});

describe("Live shadow arena", () => {
  it("starts with cash only, never backfills prior bars and ignores the provisional tail", () => {
    const data = sample([...rising, 80, 88, 89]);
    const initial = createArena(1);
    const state = sweep(initial, data);
    assert.deepEqual(initial.slots, {});
    assert.equal(state.books.all!.steps, 0);
    assert.equal(state.books.all!.initial, instruments.length * allocation);
    assert.equal(state.books.BTC!.accounts.length, 9);
    assert.equal(state.slots.BTC!.price, 89);
    assert.ok(state.books.BTC!.accounts.every(a => !a.long && !a.sides));
    data.bars.at(-1)!.close = data.bars.at(-1)!.high = 20000;
    assert.deepEqual(sweep(initial, data), state);
  });

  it("fills only the prior decision at the next close and charges both sides at mark value", () => {
    const state = series([...rising, 80, 88]);
    const book = state.books.BTC!;
    const m = book.accounts[rule("momentum")];
    assert.deepEqual(m.latest.map(f => [f.direction, f.price]), [["Sell", 88], ["Buy", 80]]);
    assert.ok(m.latest.every(f => f.signalAt < f.closeAt && f.closeAt <= f.recordedAt));
    assert.equal(m.long, 0);
    assert.equal(m.sides, 2);
    near(m.equity, 1000 * .999 * 1.10 * .999);
    near(m.fees, 1 + .001 * 999 * 1.10);
    near(m.worst, .1);
    assert.equal(book.counts.Rising, 1);
    near(m.pnl.Rising, -1);
    const benchmark = book.accounts[0];
    assert.equal(benchmark.sides, 1);
    assert.equal(benchmark.long, 1);
    near(benchmark.equity, 999 * 1.10);
    near(series([...rising, 80, 88], 0).books.BTC!.accounts[rule("momentum")].equity, 1100);
    for (const account of book.accounts) {
      near(phases.reduce((sum, p) => sum + account.pnl[p], 0), account.equity - allocation);
    }
  });

  it("uses both fees and pre-entry cash for closed expectancy, excluding the open leg", () => {
    const book = series([...rising, 80, 132, 110, 105, 140, 142]).books.BTC!;
    const hold = closedMetrics(book.accounts[0].closed);
    assert.equal(hold.count, 0);
    assert.equal(hold.expectancy, null);
    assert.equal(hold.winRate, null);
    const momentum = book.accounts[rule("momentum")];
    assert.equal(momentum.long, 1);
    const metrics = closedMetrics(momentum.closed);
    const cash = allocation * .999 ** 2 * 132 / 80;
    const end = cash * .999 ** 2 * 105 / 110;
    assert.equal(metrics.count, 2);
    assert.equal(metrics.winRate, 50);
    near(metrics.expectancy!, (end - allocation) / 2);
    near(metrics.meanWin!, cash - allocation);
    near(metrics.meanLoss!, end - cash);
    near(metrics.meanPct!, 50 * ((cash / allocation - 1) + (end / cash - 1)));
    assert.equal(metrics.ratio, null);
    const flat = closedMetrics(series([...rising, 80, 80], 0).books.BTC!.accounts[rule("momentum")].closed);
    assert.equal(flat.count, 1);
    assert.equal(flat.winRate, 0);
    assert.equal(flat.meanLoss, null);
    assert.equal(flat.meanWin, null);
    assert.equal(flat.sd, null);
  });

  it("pools full exits by scope and suppresses ratios for small or constant samples", () => {
    const pairs = Array.from({ length: 5 }, (_, i) => [80 + i, 132 + i]);
    const prices = [...rising, ...pairs.flat()];
    const returns = pairs.map(([buy, sell]) => (.999 ** 2 * sell / buy - 1) * 100);
    const mean = returns.reduce((a, b) => a + b) / returns.length;
    const ss = returns.reduce((sum, v) => sum + (v - mean) ** 2, 0);
    const momentum = rule("momentum");
    let state = createArena(1);
    for (let n = 21; n <= prices.length; n++) {
      for (const offset of [10_000, 40_000]) {
        const data = ["BTC", "ETH"].map(id => sample(prices.slice(0, n), offset, id));
        state = advanceArena(state, data, data[0].retrievedAt);
      }
    }
    const one = closedMetrics(state.books.BTC!.accounts[momentum].closed);
    assert.equal(one.count, 5);
    near(one.meanPct!, mean);
    near(one.sd!, Math.sqrt(ss / 4));
    near(one.ratio!, mean / Math.sqrt(ss / 4));
    const all = closedMetrics(state.books.all!.accounts[momentum].closed);
    assert.equal(all.count, 10);
    near(all.meanPct!, mean);
    near(all.sd!, Math.sqrt(2 * ss / 9));
    near(all.expectancy!, one.expectancy!);
    const short = series(prices.slice(0, -2)).books.BTC!.accounts[momentum];
    assert.equal(closedMetrics(short.closed).ratio, null);
    const same = series([...rising, ...pairs.flatMap(() => [80, 132])]).books.BTC!.accounts[momentum];
    assert.equal(same.closed.count, 5);
    assert.equal(closedMetrics(same.closed).ratio, null);
  });

  it("holds the original decision and basis on repeated or revised snapshots", () => {
    const state = series([...rising, 80]);
    const revise = sample([...rising, 900], 50_000);
    const again = sweep(state, revise);
    assert.equal(again.slots.BTC!.price, 80);
    assert.deepEqual(again.books, state.books);
    assert.deepEqual(sweep(again, revise), again);
    assert.equal(sweep(again, sample([...rising, 80, 88])).books.BTC!.accounts[0].equity, 999 * 1.10);
  });

  it("waits across the close for a new observation without promoting the visible provisional bar", () => {
    const previous = series(rising);
    const current = sample(rising, 40_000);
    const waiting = advanceArena(previous, [current], start + minute + 2000);
    assert.equal(waiting.slots.BTC!.active, true);
    assert.equal(waiting.books.BTC!.steps, 0);
    const next = sample([...rising, 80]);
    const ahead = advanceArena(waiting, [next], next.retrievedAt - 500);
    assert.equal(ahead.books.BTC!.steps, 0);
    assert.equal(sweep(ahead, next).books.BTC!.accounts[0].sides, 1);
    const expired = advanceArena(waiting, [current], current.evidence[0].observedAt + maxAge);
    assert.equal(expired.slots.BTC!.active, false);
  });

  it("preserves only fresh intent when the ticker or IEX trade precedes a newly completed bar", () => {
    for (const symbol of ["BTC", "AAPL"]) {
      const prior = sweep(createArena(1), sample(rising, 40_000, symbol));
      const split = sample([...rising, 80], 250, symbol);
      split.evidence[0].observedAt = start + minute - 300;
      if (symbol === "AAPL") split.bars.pop(); // IEX may omit the provisional tail.
      const waiting = sweep(prior, split);
      assert.equal(waiting.slots[symbol]!.active, true);
      assert.deepEqual(waiting.slots, prior.slots);
      assert.equal(waiting.books.all!.steps, 0);
      const slowTrade = sample([...rising, 80], 5_000, symbol);
      if (symbol === "AAPL") slowTrade.quotes[0].eventTime = start + minute - 100;
      else slowTrade.evidence[0].observedAt = start + minute - 100;
      const pending = sweep(waiting, slowTrade);
      assert.deepEqual(pending.slots, prior.slots);
      const post = sample([...rising, 88], 18_000, symbol);
      const filled = sweep(pending, post).books.all!.accounts[0];
      assert.equal(filled.sides, 1);
      assert.equal(filled.latest[0].price, 88);
      const expired = advanceArena(pending, [slowTrade], prior.slots[symbol]!.expiresAt);
      assert.equal(expired.slots[symbol]!.active, false);
      assert.equal(sweep(expired, sample([...rising, 88], 28_000, symbol)).books.all!.accounts[0].sides, 0);
      const paused = advanceArena(waiting, [split], split.retrievedAt, false);
      assert.equal(sweep(paused, post).books.all!.accounts[0].sides, 0);
      for (const change of [
        (s: Snapshot) => { s.evidence[0].hash = "invalid"; },
        (s: Snapshot) => { s.bars.splice(12, 1); },
        (s: Snapshot) => { s.bars[21].volume = 0; },
      ]) {
        const broken = structuredClone(split);
        change(broken);
        const stopped = sweep(prior, broken);
        assert.equal(stopped.slots[symbol]!.active, false);
        assert.equal(sweep(stopped, post).books.all!.accounts[0].sides, 0);
      }
    }
  });

  it("keeps strategy, venue and symbol allocations independent, including inactive slots", () => {
    let state = createArena(1);
    for (const [prices, age] of [[rising, 10_000], [rising, 40_000], [[...rising, 90], 10_000]] as const) {
      const pair = ["BTC", "AAPL"].map(id => sample([...prices], age, id));
      state = advanceArena(state, [...pair, pair[0]], pair[0].retrievedAt);
    }
    assert.equal(state.books.all!.steps, 2);
    assert.equal(state.books.all!.accounts[0].long, 2);
    assert.equal(state.books.all!.accounts[0].equity, 11_000 - 2);
    assert.equal(state.books.crypto!.accounts[0].equity, 5_000 - 1);
    assert.equal(state.books.stocks!.accounts[0].equity, 6_000 - 1);
    assert.equal(state.books.BTC!.accounts[rule("rsi")].sides, 0);
    assert.equal(state.books.AAPL!.accounts[rule("volume")].sides, 0);
  });

  it("suspends on pause, empty input, missing bars and late snapshots without retroactive fills", () => {
    const first = series(rising);
    const next = sample([...rising, 80]);
    for (const stopped of [
      advanceArena(first, [], start + 41000),
      advanceArena(first, [next], next.retrievedAt, false),
      sweep(createArena(1), sample()),
    ]) {
      const b = sweep(stopped, next).books.BTC!;
      assert.equal(b.accounts[0].sides, 0);
      assert.equal(b.counts.Gap, 1);
    }
    const position = series([...rising, 80]);
    const gap = sweep(position, sample([...rising, 80, 100, 40])).books.BTC!;
    assert.equal(gap.accounts[rule("momentum")].long, 1);
    assert.equal(gap.accounts[0].sides, 1);
    near(gap.accounts[0].pnl.Gap, -499.5);
  });

  it("requires fresh valid evidence, a recent post-close trade and volume", () => {
    const base = createArena(1);
    const data = sample();
    assert.equal(advanceArena(base, [data], data.retrievedAt + maxAge).books.all, undefined);
    assert.equal(advanceArena(base, [data], data.retrievedAt - 1).books.all, undefined);
    assert.equal(sweep(createArena(5), data).books.all, undefined);
    data.evidence[1].hash = "bad";
    assert.equal(sweep(base, data).books.all, undefined);
    const dry = sample();
    dry.bars.at(-2)!.volume = 0;
    assert.equal(sweep(base, dry).books.all, undefined);
    const iex = sample(rising, 55_000, "AAPL");
    iex.quotes[0].eventTime = iex.retrievedAt - maxAge;
    assert.equal(sweep(base, iex).books.all, undefined);
    const old = sample(rising, 5000, "AAPL");
    old.quotes[0].eventTime = start - 1;
    assert.equal(sweep(base, old).books.all, undefined);
    assert.throws(() => createArena(1, 101));
    assert.throws(() => createArena(2));
  });

  it("distinguishes volatility, momentum, adaptive and volume predicates", () => {
    const fresh = sample();
    fresh.bars.at(-2)!.volume = 2;
    const trend = sweep(createArena(1), fresh).slots.BTC!;
    assert.equal(trend.phase, "Rising");
    for (const id of ["trend", "breakout", "momentum", "blend", "volume", "adaptive"]) assert.equal(trend.next[rule(id)], true);
    const selloff = series([...rising].reverse()).slots.BTC!;
    assert.equal(selloff.phase, "Falling");
    assert.equal(selloff.next[rule("rsi")], true);
    assert.equal(selloff.next[rule("adaptive")], false);
    const flat = series(rising.map(() => 100)).slots.BTC!;
    assert.equal(flat.phase, "Range");
    assert.deepEqual(flat.next, strategies.map(s => s.id === "hold"));
  });

  it("bounds chart memory and retains full-session totals", () => {
    const curve = Array.from({ length: frameLimit + 25 }, (_, i) => i + 100);
    const book = series(curve).books.BTC!;
    assert.equal(book.steps, curve.length - 21);
    assert.equal(book.frames.length, frameLimit);
    assert.equal(book.accounts[0].sides, 1);
    near(book.accounts[0].equity, 999 * curve.at(-1)! / curve[21]);
  });

  it("keeps replay isolated and excludes stale, provisional or insufficient history", () => {
    const data = sample([...rising, 80, 88]);
    const replay = replayArena(data, data.retrievedAt)!;
    assert.equal(replay.books.BTC!.steps, 2);
    assert.equal(replay.books.BTC!.accounts[0].equity, 999 * 1.10);
    assert.equal(sweep(createArena(1), data).books.BTC!.steps, 0);
    assert.equal(replayArena(data, data.retrievedAt + maxAge), null);
    assert.equal(replayArena(sample(), start + 10_000), null);
    data.bars.at(-1)!.close = data.bars.at(-1)!.high = 2000;
    assert.deepEqual(replayArena(data, data.retrievedAt), replay);
  });
});

