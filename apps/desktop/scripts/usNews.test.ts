import assert from "node:assert/strict";
import { test } from "node:test";
import { newsIds, topics, type ContextReading, type NewsId } from "../src/lib/context.ts";
import { maxAge, sources, type Snapshot } from "../src/lib/markets.ts";
import { replayFile } from "../src/lib/newsReplay.ts";
import { advanceEquity, advanceMark, advanceStudy, emptyStudy, rankUS, type NewsTable, type Study } from "../src/lib/newsStudy.ts";

// Synthetic UTC observations with an explicit clock. The equity watchlist is
// retrieved while MSFT is selected. Only the SPY trade is a valid study mark.
const minute = 60_000, hour = 60 * minute, step = 15 * minute;
const topic = "gdelt-us-stocks";
const at = Date.parse("2026-08-03T15:04:00Z");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";
const mark = (time = at, price = 100) => ({ at: time, price, hash: "b".repeat(64) });

function news(id: NewsId = topic, observedAt = at - 2000, value = 10): ContextReading {
  return {
    provider: id, metric: topics[id].metric, value, unit: "articles", hash: "a".repeat(64), observedAt,
    asOf: iso(Math.floor(observedAt / step) * step - step),
    coverage: { total: 500, priorHits: 10, priorTotal: 1000, bins: 8, minutes: 15 },
  };
}

function equity(time = at, event = time - 1000, price = 100): Snapshot {
  const symbols = ["AAPL","MSFT","NVDA","TSLA","SPY","QQQ"];
  const range = { open: 100, high: 300, low: 50, volume: 200 };
  const start = iso(time - 7 * 24 * hour).slice(0,10);
  return {
    provider: sources.stocks, asset: "MSFT", interval: 15, retrievedAt: time + 250,
    evidence: [
      { path: "/v2/stocks/snapshots?symbols=" + symbols.join(",") + "&feed=iex", observedAt: time, hash: mark().hash },
      { path: "/v2/stocks/bars?symbols=MSFT&timeframe=15Min&limit=180&sort=desc&feed=iex&adjustment=raw&start=" + start,
        observedAt: time + 250, hash: "c".repeat(64) },
    ],
    quotes: symbols.map(symbol => ({ ...range, symbol, price: symbol === "SPY" ? price : 150,
      eventTime: symbol === "SPY" ? event : time })),
    bars: [{ ...range, time: Math.floor(time / step) * 900, close: 200 }],
  };
}

function observe(state: Study, reading: ContextReading | undefined, data: Snapshot, id: NewsId = topic) {
  return advanceStudy(state, reading, data, data.retrievedAt, id);
}

test("US rankings compare the newest eligible quarter-hour by relative share, with stable ties", () => {
  const tech = news("gdelt-us-tech", at - 95_000, 25);
  tech.coverage!.total = 2500;
  const table: NewsTable = {
    gdelt: { on: true, reading: news("gdelt", at, 400) },
    "gdelt-us-stocks": { on: true, reading: news() },
    "gdelt-us-tech": { on: true, reading: tech },
    "gdelt-us-weather": { on: true, reading: news("gdelt-us-weather", at, 0) },
    "gdelt-us-jobs": { on: true, reading: news("gdelt-us-jobs", at - minute, 10) },
    "gdelt-us-energy": { on: true, reading: news("gdelt-us-energy", at - step, 200) },
    "gdelt-us-trade": { on: false, reading: news("gdelt-us-trade", at, 300) },
    "gdelt-us-prices": { on: true, reading: news("gdelt-us-jobs", at, 250) },
  };
  const copy = structuredClone(table);
  const ranked = rankUS(table, at);
  assert.deepEqual(table, copy);
  assert.deepEqual(ranked.map(r => [r.id, r.hits, r.ratio, r.elevated]), [
    ["gdelt-us-jobs",10,2,true], [topic,10,2,true], ["gdelt-us-tech",25,1,false], ["gdelt-us-weather",0,0,false],
  ]);
  assert.ok(ranked.every(r => r.bin === Date.parse("2026-08-03T14:45:00Z")));
  assert.deepEqual(rankUS(table, at + 20 * minute), []);
});

test("a disabled, stale, future or insufficient reading cannot claim a rank", () => {
  const reading = news();
  const table: NewsTable = { [topic]: { on: true, reading } };
  assert.equal(rankUS(table, reading.observedAt + 20 * minute - 1).length, 1);
  assert.deepEqual(rankUS(table, reading.observedAt + 20 * minute), []);
  for (const invalid of [
    undefined, news(topic, at + 1), { ...reading, asOf: iso(at - 4 * minute) },
    { ...reading, asOf: iso(at - hour - 4 * minute) }, { ...reading, coverage: undefined },
    { ...reading, coverage: { ...reading.coverage!, bins: 7 } },
    { ...reading, coverage: { ...reading.coverage!, priorHits: 9 } },
  ]) assert.deepEqual(rankUS({ [topic]: { on: true, reading: invalid } }, at), []);
});

test("a US trial needs an in-session trade, observation and full 61-minute labeling window", () => {
  function canStart(time: number, event = time) {
    return !!advanceEquity(emptyStudy(), news(topic, time - 2000), mark(time), event, time).pending;
  }
  for (const [open, close] of [
    ["2026-03-06T14:30:00Z", "2026-03-06T21:00:00Z"],
    ["2026-03-09T13:30:00Z", "2026-03-09T20:00:00Z"],
    ["2026-11-27T14:30:00Z", "2026-11-27T18:00:00Z"], // Thanksgiving Friday.
    ["2028-07-03T13:30:00Z", "2028-07-03T17:00:00Z"],
  ]) {
    const start = Date.parse(open), limit = Date.parse(close) - hour - minute;
    assert.equal(canStart(start - 1), false);
    assert.equal(canStart(start, start - 1), false);
    assert.equal(canStart(start), true);
    assert.equal(canStart(limit - 1), true);
    assert.equal(canStart(limit), false);
    assert.equal(canStart(Date.parse(close)), false);
  }
  for (const day of ["2026-11-26", "2026-11-28", "2026-12-25", "2029-08-03"]) {
    assert.equal(canStart(Date.parse(day + "T16:00:00Z")), false);
  }
});

test("both SPY clocks must follow ingestion and remain fresh, even with newer peer quotes", () => {
  const state = emptyStudy(), r = news(topic, at - minute);
  for (const event of [undefined, NaN, Infinity, at - .5, at + 1, at - maxAge, at - minute]) {
    assert.equal(advanceEquity(state, r, mark(), event, at), state);
  }
  assert.ok(advanceEquity(state, r, mark(), at - maxAge + 1, at).pending);
  assert.equal(advanceEquity(state, news(), mark(), news().observedAt, at), state);
  assert.equal(advanceEquity(state, news(), mark(at + 1), at, at), state);
  assert.equal(advanceEquity(state, news("gdelt"), mark(), at, at), state);
  for (const event of [undefined, at + 1, at - maxAge, news().observedAt - 1]) {
    const data = equity();
    data.quotes.find(q => q.symbol === "SPY")!.eventTime = event;
    assert.equal(observe(state, news(), data), state);
  }
  assert.equal(advanceStudy(state, news(), equity(), at, topic), state);
});

test("each US topic uses the SPY ticker observation and evidence, never BTC or the selected candle", () => {
  const state = emptyStudy(), data = equity(), original = structuredClone(data);
  for (const id of newsIds.filter(i => i !== "gdelt")) {
    const r = news(id);
    const trial = observe(state, r, data, id).pending;
    assert.ok(trial);
    assert.deepEqual(trial.start, mark());
    assert.equal(trial.observed, r.observedAt);
    assert.equal(trial.hash, r.hash);
    assert.equal(trial.due, at + hour);
    assert.equal(observe(state, r, data, "gdelt"), state);
    assert.equal(observe(state, r, { ...data, provider: sources.crypto }, id), state);
  }
  assert.deepEqual(data, original);
  assert.equal(observe(state, news("gdelt"), data), state);
  assert.equal(observe(state, news("gdelt-us-tech"), data), state);
  assert.equal(observe(state, news(), { ...data, evidence: [] }), state);
  assert.equal(observe(state, news(), { ...data, quotes: data.quotes.filter(q => q.symbol !== "SPY") }), state);
  assert.equal(observe(state, news(), equity(at, at, NaN)), state);
});

test("SPY outcomes require a qualifying trade at the horizon, never a late or overnight backfill", () => {
  const pending = observe(emptyStudy(), news(), equity());
  const due = pending.pending!.due;
  assert.equal(observe(pending, undefined, equity(due, due - 1)), pending);
  assert.equal(observe(pending, news("gdelt-us-jobs", due), equity(due, due)), pending);
  for (const delay of [0, minute]) {
    const labeled = observe(pending, undefined, equity(due + delay, due + delay, 99.5));
    assert.equal(labeled.results.length, 1);
    assert.equal(labeled.results[0].hit, true);
    assert.deepEqual(labeled.results[0].end, mark(due + delay, 99.5));
    assert.equal(labeled.pending, undefined);
    assert.equal(labeled.missed, 0);
  }
  const postClose = Date.parse("2026-08-03T20:00:00Z");
  assert.equal(observe(pending, undefined, equity(postClose)), pending);
  for (const delayed of [due + minute + 1, at + 24 * hour]) {
    const missed = observe(pending, undefined, equity(delayed));
    assert.equal(missed.missed, 1);
    assert.equal(missed.pending, undefined);
    assert.deepEqual(missed.results, []);
    assert.equal(observe(missed, undefined, equity(due, due)), missed);
  }
});

test("a pending trial stays bound to one topic and instrument even without a newer news row", () => {
  const kraken = (time: number): Snapshot => {
    const base = equity(time);
    return {
      ...base, provider: sources.crypto, asset: "BTC",
      evidence: [
        { ...base.evidence[0], path: "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD" },
        { ...base.evidence[1], path: "/0/public/OHLC?pair=XBTUSD&interval=15" },
      ],
      quotes: ["BTC", "ETH", "SOL", "LINK", "AVAX"].map(symbol => ({
        symbol, open: 100, price: 200, high: 300, low: 50, volume: 200,
      })),
    };
  };
  const pending = observe(emptyStudy(), news(), equity());
  const btc = observe(emptyStudy(), news("gdelt"), kraken(at), "gdelt");
  const due = at + hour;
  assert.equal(pending.pending?.due, due);
  assert.equal(btc.pending?.due, due);
  const fresh = emptyStudy();
  assert.equal(advanceMark(fresh, news(), mark(), at), fresh);
  assert.equal(advanceMark(pending, undefined, mark(due), due), pending);
  assert.equal(advanceMark(pending, news(topic, due), mark(due), due), pending);
  assert.equal(advanceMark(btc, news(), mark(due), due), btc);
  assert.equal(observe(pending, undefined, kraken(due), "gdelt"), pending);
  assert.equal(observe(pending, undefined, equity(due, due), "gdelt-us-jobs"), pending);
  assert.equal(advanceEquity(pending, news("gdelt"), mark(due), due, due), pending);
  assert.equal(advanceEquity(pending, news("gdelt-us-tech"), mark(due), due, due), pending);
  assert.equal(observe(btc, undefined, equity(due, due)), btc);
  assert.equal(advanceEquity(btc, undefined, mark(due), due, due), btc);
  const labeled = observe(pending, undefined, equity(due, due));
  assert.equal(labeled.results.length, 1);
  assert.equal(observe(labeled, news("gdelt-us-jobs",due + minute), equity(due + 2 * minute), "gdelt-us-jobs"), labeled);
});

const encode = (...rows: unknown[]) => new TextEncoder().encode(JSON.stringify(rows)).buffer;
const article = (source: string) => {
  const { asOf, value, coverage, observedAt } = news();
  return { source, asOf, value, coverage, observedAt };
};
const spy = (observedAt: number, eventTime = observedAt, price = 100) =>
  ({ source: "alpaca-iex-spy", observedAt, eventTime, price });

test("US replays bind each exact news series to SPY with a separately timed trade", async () => {
  const due = at + hour;
  const hashes = new Set<string>();
  for (const [source, series] of [
    ["gdelt", "gdelt-us-stocks"], ["finnhub", "finnhub-us-stocks"], ["alpha-vantage", "alpha-vantage-us-stocks"],
  ] as const) {
    const file = encode(article(series), spy(at,at - 1), spy(due,due - 1,50), spy(due + 1,due,100.5));
    const { hash, study, rows } = await replayFile(file, due + 1, topic, source);
    hashes.add(hash);
    assert.equal(rows, 4);
    assert.equal(study.results.length, 1);
    const [result] = study.results;
    assert.equal(result.hash, hash);
    assert.equal(result.ratio, 2);
    assert.equal(result.hit, true);
    assert.deepEqual(result.start, { at, price:100, hash });
    assert.deepEqual(result.end, { at:due + 1, price:100.5, hash });
    await assert.rejects(replayFile(file, due + 1, "gdelt-us-jobs", source));
    await assert.rejects(replayFile(file, due + 1, topic, source === "gdelt" ? "finnhub" : "gdelt"));
    await assert.rejects(replayFile(encode(article(source),spy(at)), due, topic, source));
  }
  assert.equal(hashes.size, 3);
});

test("a replay cannot replace SPY trade time with a ticker, another series or a future event", async () => {
  const r = article(topic);
  for (const row of [
    { source:"kraken", observedAt:at, price:100 },
    { ...spy(at), source:"alpaca-iex-qqq" }, { ...spy(at), eventTime:undefined },
    spy(at,at + 1), spy(at,at,0), { ...spy(at), symbol:"SPY" },
  ]) await assert.rejects(replayFile(encode(r,row), at, topic));
  for (const event of [r.observedAt, at - maxAge]) {
    const { study } = await replayFile(encode(r,spy(at,event)), at, topic);
    assert.deepEqual(study, emptyStudy());
  }
  const { study } = await replayFile(encode(r,spy(at),spy(at + hour + minute + 1)), at + 2 * hour, topic);
  assert.equal(study.missed, 1);
  assert.deepEqual(study.results, []);
});
