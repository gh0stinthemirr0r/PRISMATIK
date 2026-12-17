import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { instruments, maxAge, sources, type Asset, type Snapshot } from "../src/lib/markets.ts";
import { maxPriceBytes, maxPriceFiles, priceFile, reactions, rememberPrices, sourceReactions, sectorEtfs, type NewsEvent } from "../src/lib/newsReactions.ts";

import { compareSources, sourceFile } from "../src/lib/newsSources.ts";

const min = 60_000, bin = 15 * min;
const now = Date.parse("2026-12-16T20:15:08Z");
const at = Date.parse("2026-12-16T15:00:00Z");
const topic = "gdelt-us-jobs";
const digest = "f".repeat(64);
const event = (t = at, ratio = 2): NewsEvent =>
  ({ topic, at: t - bin, observedAt: t, ratio, hash: digest });

function snapshot(symbol: Asset["symbol"], interval = 15, observed = now): Snapshot {
  const market = instruments.find(a => a.symbol === symbol)!.market;
  const crypto = market === "crypto";
  const watch = instruments.filter(a => a.market === market).map(a => a.symbol);
  const pair = (s: string) => (s === "BTC" ? "XBT" : s) + "USD";
  const step = interval * min;
  const latest = Math.floor(observed / step) * step;
  const frame = interval === 60 ? "1Hour" : interval + "Min";
  const firstDate = new Date(observed - 7 * 86400_000).toISOString().slice(0, 10);
  const paths = crypto ? [
    "/0/public/Ticker?pair=" + watch.map(pair).join(","),
    "/0/public/OHLC?pair=" + pair(symbol) + "&interval=" + interval,
  ] : [
    "/v2/stocks/snapshots?symbols=" + watch.join(",") + "&feed=iex",
    "/v2/stocks/bars?symbols=" + symbol + "&timeframe=" + frame +
      "&limit=180&sort=desc&feed=iex&adjustment=raw&start=" + firstDate,
  ];
  const range = { open: 100, high: 300, low: 1, volume: 20 };
  return {
    asset: symbol, interval, provider: sources[market], retrievedAt: observed,
    evidence: paths.map((path, i) => ({ path, observedAt: observed - (1 - i) * 200, hash: String(i).repeat(64) })),
    bars: Array.from({ length: 160 }, (_, i) =>
      ({ ...range, time: (latest - (159 - i) * step) / 1000, close: 101 })),
    quotes: watch.map(symbol => ({ ...range, symbol, price: 100, ...(crypto ? {} : { eventTime: observed - 1000 }) })),
  };
}
const row = (table: ReturnType<typeof reactions>, symbol = "BTC") => table.rows.find(r => r.asset.symbol === symbol)!;
const near = (n: number | null | undefined, target: number) => assert.ok(n != null && Math.abs(n - target) < 1e-10);
const bar = (s: Snapshot, t: number) => s.bars.find(b => b.time === t / 1000)!;

test("uses receipt time, excludes the containing bar and compares equal, complete horizons", () => {
  const btc = snapshot("BTC");
  bar(btc, at).open = 1;
  bar(btc, at).close = 300;
  bar(btc, at - bin).close = 99;
  bar(btc, at + bin).open = 50;
  for (const horizon of [15, 60, 240] as const) {
    const sample = row(reactions([btc], [event()], topic, now, horizon)).samples[0];
    assert.equal(sample.event.hash, digest);
    assert.equal(sample.after.start, at + bin);
    assert.equal(sample.after.end, at + bin + horizon * min);
    near(sample.after.change, 102);
    assert.equal(sample.before!.start, at - horizon * min);
    assert.equal(sample.before!.end, at);
    near(sample.before!.change, -1);
  }
  const delayed = { ...event(), observedAt: at + bin + 1 };
  assert.equal(row(reactions([btc], [delayed], topic, now, 15)).samples[0].after.start, at + 2 * bin);
});

test("provider cutoffs reject provisional, stale and future evidence, including at rollover", () => {
  const btc = snapshot("BTC");
  const recent = event(now - 8_000 - bin);
  const pending = reactions([btc], [recent], topic, now, 15);
  assert.equal(row(pending).skipped.pending, 1);
  assert.deepEqual(pending.pending, {received: recent.observedAt, start: now - 8000, end: now - 8000 + bin});
  assert.equal(reactions([btc], [recent], topic, NaN, 15).total, 0);
  assert.equal(row(reactions([btc], [event()], topic, now + maxAge - 200, 15)).issue, "No fresh bars");
  assert.equal(row(reactions([btc], [event()], topic, now - 1, 15)).stats.count, 0);
  btc.evidence[0].observedAt = now - 8_001;
  assert.equal(row(reactions([btc], [event()], topic, now, 15)).stats.count, 0);
  const spy = snapshot("SPY");
  spy.quotes.find(q => q.symbol === "SPY")!.eventTime = now - maxAge;
  assert.equal(row(reactions([spy], [event()], topic, now, 15), "SPY").stats.count, 0);
  assert.equal(row(reactions([snapshot("BTC", 60)], [event()], topic, now, 15)).issue, "Need shorter bars");
});

test("the first observation of each bin wins, disjoint windows precede cohort filtering", () => {
  const btc = snapshot("BTC");
  const events = [
    event(at + 4 * bin, 0.5), event(at + bin, 1), { ...event(), observedAt: at + 200, ratio: 1 },
    event(), { ...event(), topic: "gdelt" }, event(at + 30 * bin), { ...event(at + 8 * bin), hash: "abc" },
    { ...event(at + 9 * bin), ratio: NaN }, { ...event(at + 10 * bin), observedAt: at },
  ] satisfies NewsEvent[];
  const data = reactions([btc], events, topic, now, 60);
  assert.equal(data.events, 3);
  const r = row(data);
  assert.equal(r.stats.count, 2);
  assert.equal(r.stats.paired, 1);
  assert.equal(r.skipped.overlap, 1);
  assert.equal(r.samples[0].event.ratio, 2);
  assert.equal(r.samples[1].before, undefined);
  const ordinary = row(reactions([btc], events, topic, now, 60, "ordinary"));
  assert.equal(ordinary.samples.length, 1);
  assert.equal(ordinary.samples[0].event.ratio, 0.5);
  assert.equal(ordinary.stats.before, null);
  assert.equal(ordinary.stats.after, null);
  assert.equal(row(reactions([btc], events, topic, now, 60, "elevated")).stats.count, 1);
});

test("US windows stay inside core hours, reject missing or shifted bars and permit forward-only 240m", () => {
  const spy = snapshot("SPY");
  const study = (s: Snapshot, t: number, length: 15 | 60 | 240 = 60) =>
    row(reactions([s], [event(t)], topic, s.retrievedAt, length), "SPY");
  assert.equal(study(spy, at - 3 * bin).skipped.outside, 1);
  assert.equal(study(spy, at + 20 * bin).skipped.outside, 1);
  const long = study(spy, at, 240);
  assert.equal(long.stats.count, 1);
  assert.equal(long.stats.paired, 0);
  assert.equal(study(spy, at, 15).stats.paired, 1);
  spy.bars = spy.bars.filter(b => b.time * 1000 !== at + 2 * bin);
  assert.equal(study(spy, at).skipped.gaps, 1);
  assert.equal(study(spy, at + bin, 15).stats.count, 0);
  spy.bars = spy.bars.map(b => ({ ...b, time: b.time + 60 })).slice(0, -1);
  assert.equal(study(spy, at, 15).issue, "No fresh bars");
  const early = Date.parse("2026-12-24T17:45:08Z");
  assert.equal(study(snapshot("SPY", 15, early), early - 8_000 - 2 * bin).skipped.outside, 1);
  const weekend = now + 3 * 86400_000;
  assert.equal(study(snapshot("SPY", 15, weekend), at).issue, "Outside US hours");
});

test("benchmarks use only coincident outcomes and disclose the smaller sample size", () => {
  const snapshots = instruments.map(asset => snapshot(asset.symbol));
  const eth = snapshots.find(s => s.asset === "ETH")!;
  const spy = snapshots.find(s => s.asset === "SPY")!;
  bar(eth, at + bin).close = 96;
  bar(eth, at + 5 * bin).close = 102;
  bar(spy, at + bin).close = 98;
  spy.bars = spy.bars.filter(b => b.time * 1000 !== at + 5 * bin);
  const events = [event(), event(at + 4 * bin)];
  const table = reactions(snapshots, events, topic, now, 15);
  assert.equal(table.rows.filter(r => r.stats.count).length, 11);
  const crypto = row(table, "ETH"), stock = row(table, "NVDA");
  assert.equal(crypto.benchmark, "BTC");
  assert.equal(crypto.stats.up, 1);
  near(crypto.stats.median, -1);
  near(crypto.stats.average, -1);
  near(crypto.stats.excess, -2);
  assert.equal(stock.benchmark, "SPY");
  assert.equal(stock.stats.count, 2);
  assert.equal(stock.stats.matched, 1);
  near(stock.stats.excess, 3);
  assert.equal(row(table).stats.excess, null);
  const mismatch = reactions([eth, snapshot("BTC", 5)], events, topic, now, 15);
  assert.equal(row(mismatch, "ETH").stats.excess, null);
});

const bytes = (text: string) => Uint8Array.from(Buffer.from(text)).buffer;
const file = (data: unknown) => priceFile(bytes(JSON.stringify(data)), now);
const local = (time: number) => ({ symbol: "ETH", time, observedAt: time + bin, open: 100, close: 103 });

test("authorized local files isolate prices from live quotes and preserve file digests", async () => {
  const lines = [local(at - bin), local(at), local(at + bin)];
  const prices = await file(lines);
  assert.equal(prices.hash, createHash("sha256").update(JSON.stringify(lines)).digest("hex"));
  const report = reactions([snapshot("BTC"), snapshot("ETH")], [event()], topic, now, 15, "all", [prices]);
  assert.equal(row(report).issue, "No local bars");
  const eth = row(report, "ETH");
  assert.equal(eth.hash, prices.hash);
  near(eth.stats.average, 3);
  near(eth.stats.before, 3);
  assert.equal(eth.stats.excess, null);
  assert.equal(row(reactions([], [event()], topic, now, 60, "all", [prices]), "ETH").skipped.gaps, 1);
});

test("rewinding the local archive admits only bars already received by the selected cutoff", async () => {
  const late = { ...local(at + bin), observedAt: at + 3 * bin };
  const prices = await file([local(at), late, local(at + 3 * bin), local(at + 4 * bin)]);
  const count = (time: number) => row(reactions([], [event()], topic, time, 15, "all", [prices]), "ETH").stats.count;
  assert.equal(count(late.observedAt - 1), 0);
  assert.equal(count(late.observedAt), 1);
});

test("all eleven sector funds require local files, use core hours and match only imported SPY", async () => {
  const labels = {
    XLC: "Communication Services", XLY: "Consumer Discretionary", XLP: "Consumer Staples",
    XLE: "Energy", XLF: "Financials", XLV: "Health Care", XLI: "Industrials",
    XLB: "Materials", XLRE: "Real Estate", XLK: "Technology", XLU: "Utilities",
  };
  assert.deepEqual(Object.fromEntries(sectorEtfs.map(f => [f.symbol, f.name])), labels);
  assert.equal(maxPriceFiles, 22);
  assert.equal(instruments.length, 11);
  const spy = snapshot("SPY");
  const sweep = reactions([spy, { ...spy, asset: "XLE" }], [event()], topic, now, 15);
  assert.equal(sweep.rows.length, 11);
  assert.ok(!sweep.rows.some(r => r.asset.symbol === "XLE"));
  const series = (symbol: string, close: number) =>
    file([at - 2 * bin, at - bin, at, at + bin].map(time => ({ ...local(time), symbol, close })));
  const sectors = await Promise.all(Object.keys(labels).map(id => series(id, 102)));
  const single = reactions([spy], [event()], topic, now, 15, "all", [sectors[0]]);
  assert.equal(single.rows.length, 12);
  assert.equal(row(single, "XLC").stats.excess, null);
  const report = reactions([spy], [event(at - 3 * bin), event()], topic, now, 15,
    "all", [...sectors, await series("SPY", 101)]);
  for (const id of Object.keys(labels)) {
    const sector = row(report, id);
    assert.equal(sector.benchmark, "SPY");
    assert.equal(sector.skipped.outside, 1);
    assert.equal(sector.stats.matched, 1);
    near(sector.stats.excess, 1);
  }
  await assert.rejects(series("XLEI", 101));
});

test("momentum and tone evidence are preserved only with valid finite fields and digests", () => {
  const crypto = snapshot("BTC");
  const news = { ...event(), tone: -1.25, toneHash: "ab".repeat(32), momentum: 0 };
  assert.deepEqual(row(reactions([crypto], [news], topic, now, 15)).samples[0].event, news);
  for (const patch of [{ momentum: NaN }, { tone: Infinity }, { toneHash: "invalid" }]) {
    assert.equal(reactions([crypto], [{ ...news, ...patch }], topic, now, 15).total, 0);
  }
});

test("local imports fail closed on invalid fields, clocks, prices, symbols, bytes and limits", async () => {
  const first = local(at), second = local(at + bin);
  for (const rows of [[], [null], [first, first], [second, first], [first, { ...second, symbol: "BTC" }],
    [local(at + 1)], [local(Date.UTC(2025, 11))], [local(now - 8000)], [local(at), { ...second, extra: 1 }],
    [{ ...first, close: "100" }], [{ ...first, open: 0 }], [{ ...first, observedAt: at + bin - 1 }],
    [{ ...first, observedAt: now }, second], [{ ...first, symbol: "UNKNOWN" }], Array(10_001).fill(first)]) {
    await assert.rejects(file(rows));
  }
  await assert.rejects(priceFile(new ArrayBuffer(maxPriceBytes + 1), now));
  await assert.rejects(priceFile(Uint8Array.from([255]).buffer, now));
  await assert.rejects(priceFile(bytes(JSON.stringify([first]).replace('"open":100', '"open":99,"open":100')), now));
});

test("first-received live bars keep their original price, clock and digest, without masking a stale sweep", async()=>{
  const cache=new Map();
  const earlier=snapshot("BTC",15,at+1000);
  earlier.evidence[1].hash="e".repeat(64);
  bar(earlier,at-bin).close=99;
  rememberPrices(cache,earlier,earlier.retrievedAt);
  const later=snapshot("BTC");
  rememberPrices(cache,later,now);
  const file=await sourceFile(new TextEncoder().encode(JSON.stringify([{
    source:"finnhub-crypto",value:5,asOf:"2026-12-16T14:00:00Z",observedAt:at+2000,
  }])).buffer,now);
  const {events}=compareSources(file.readings,"gdelt","finnhub-crypto",now);
  const run=(cutoff:number)=>row(sourceReactions([later],events,"finnhub-crypto",cutoff,15,undefined,cache));
  const trial=run(now).samples[0];
  assert.equal(trial.before?.observedAt,earlier.retrievedAt);
  assert.deepEqual(trial.before?.hashes,["e".repeat(64)]);
  assert.equal(trial.before?.close,99);
  assert.equal(trial.after.observedAt,later.retrievedAt);
  assert.equal(run(now+maxAge).stats.count,0);
  const next=snapshot("BTC",5,now+60000);
  rememberPrices(cache,next,next.retrievedAt);
  assert.equal(cache.get("BTC").step,5*min);
});
