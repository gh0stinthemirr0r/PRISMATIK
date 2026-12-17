import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  instruments, maxAge, readSnapshot, type Asset, type Snapshot,
} from "../src/lib/markets.ts";

// Offline bridge fixtures. Keep contract expectations independent of the UI catalog.
const now = Date.parse("2026-08-04T15:30:12Z");
const day = 86_400_000;
const btc = instruments.find((item) => item.symbol === "BTC")!;
const aapl = instruments.find((item) => item.symbol === "AAPL")!;
const crypto = ["BTC", "ETH", "SOL", "LINK", "AVAX"];
const stocks = ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"];

function snapshot(asset: Asset, interval = 5, observed = now): Snapshot {
  const iex = asset.market === "stocks";
  const step = interval * 60;
  const last = Math.floor(observed / 1000 / step) * step;
  const start = new Date(observed - 7 * day).toISOString().slice(0, 10);
  const timeframe = interval === 60 ? "1Hour" : `${interval}Min`;
  const pair = asset.symbol === "BTC" ? "XBTUSD" : asset.symbol + "USD";
  const paths = iex
    ? [
        "/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA,TSLA,SPY,QQQ&feed=iex",
        `/v2/stocks/bars?symbols=${asset.symbol}&timeframe=${timeframe}&limit=180&sort=desc&feed=iex&adjustment=raw&start=${start}`,
      ]
    : [
        "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD",
        `/0/public/OHLC?pair=${pair}&interval=${interval}`,
      ];
  const range = { open: 10, high: 12, low: 8, volume: iex ? 35 : 0.125 };
  return {
    asset: asset.symbol, provider: iex ? "Alpaca IEX" : "Kraken", interval, retrievedAt: observed,
    bars: [last - step, last].map((time) => ({ ...range, time, close: 11 })),
    quotes: (iex ? stocks : crypto).map((symbol) => ({
      ...range, symbol, price: 9, ...(iex ? { eventTime: observed - 2000 } : {}),
    })),
    evidence: paths.map((path, index) => ({
      path, hash: (index ? "bc" : "01").repeat(32), observedAt: observed - (index ? 0 : 300),
    })),
  };
}

function rejects(asset: Asset, mutate: (s: Snapshot) => void) {
  const s = snapshot(asset);
  mutate(s);
  assert.equal(readSnapshot(s, asset, 5, now), null, String(mutate));
}

describe("readSnapshot", () => {
  it("accepts both connector formats and each supported symbol and interval", () => {
    assert.deepEqual(instruments.map((i) => i.symbol), [...crypto, ...stocks]);
    for (const asset of instruments) {
      for (const interval of [1, 5, 15, 60]) {
        const s = snapshot(asset, interval);
        assert.deepEqual(readSnapshot(s, asset, interval, now), s);
      }
    }
  });

  it("rejects unavailable, incomplete, unsupported or mismatched selections", () => {
    for (const data of [null, undefined, false, [], {}, { error: "offline" }]) {
      assert.equal(readSnapshot(data, btc, 5, now), null);
    }
    assert.equal(readSnapshot(snapshot(btc, 2), btc, 2, now), null);
    rejects(btc, (s) => { s.provider = "Alpaca IEX"; });
    rejects(aapl, (s) => { s.asset = "MSFT"; });
    rejects(aapl, (s) => { s.interval = 1; });
    rejects(btc, (s) => { s.quotes.pop(); });
    rejects(aapl, (s) => { s.quotes[1] = s.quotes[0]; });
    rejects(btc, (s) => { s.quotes[1].symbol = "AAPL"; });
    rejects(aapl, (s) => { s.quotes.push(s.quotes[0]); });
  });

  it("requires ordered evidence for this exact venue, watchlist, asset and resolution", () => {
    rejects(btc, (s) => { s.evidence.pop(); });
    rejects(aapl, (s) => { s.evidence.push(s.evidence[0]); });
    rejects(btc, (s) => { s.evidence[0].hash = "g".repeat(64); });
    rejects(aapl, (s) => { s.evidence[1].hash = "a".repeat(63); });
    rejects(btc, (s) => { s.evidence[0].path = "/0/public/Ticker?pair=XBTUSD"; });
    rejects(aapl, (s) => { s.evidence[0].path = s.evidence[0].path.replace("iex", "sip"); });
    rejects(btc, (s) => { s.evidence[1].path = s.evidence[1].path.replace("XBTUSD", "ETHUSD"); });
    rejects(aapl, (s) => { s.evidence[1].path = s.evidence[1].path.replace("5Min", "1Min"); });
    rejects(aapl, (s) => { s.evidence[1].path += "&extra=1"; });
    rejects(btc, (s) => { s.evidence[1].path = s.evidence[0].path; });
    rejects(btc, (s) => { s.evidence[0].observedAt = now + 1; });
    rejects(aapl, (s) => { s.retrievedAt -= 1; });
  });

  it("checks each observation independently at the freshness and clock-skew boundaries", () => {
    const s = snapshot(btc);
    const ticker = s.evidence[0].observedAt;
    assert.ok(readSnapshot(s, btc, 5, ticker + maxAge - 1));
    assert.equal(readSnapshot(s, btc, 5, ticker + maxAge), null);
    assert.ok(readSnapshot(s, btc, 5, now - 2000));
    assert.equal(readSnapshot(s, btc, 5, now - 2001), null);
    assert.equal(readSnapshot(s, btc, 5, NaN), null);
    rejects(aapl, (data) => { data.evidence[0].observedAt /= 1000; });
  });

  it("rejects malformed prices, quantities, times and unbounded histories", () => {
    for (const asset of [btc, aapl]) {
      rejects(asset, (s) => { s.quotes[0].price = 0; });
      rejects(asset, (s) => { s.quotes[0].low = 20; });
      rejects(asset, (s) => { s.quotes[1].volume = -1; });
      rejects(asset, (s) => { s.bars[0].close = Number.NaN; });
      rejects(asset, (s) => { s.bars[1].high = Infinity; });
      rejects(asset, (s) => { s.bars[0].open = 7; });
      rejects(asset, (s) => { s.bars[1].close = 13; });
      rejects(asset, (s) => { s.bars[1].time *= 1000; });
      rejects(asset, (s) => { s.bars[0].time += 1; });
      rejects(asset, (s) => { s.bars.reverse(); });
      rejects(asset, (s) => { s.bars[0] = s.bars[1]; });
      rejects(asset, (s) => { s.bars = []; });
      rejects(asset, (s) => {
        const last = s.bars[1];
        const count = asset === btc ? 241 : 181;
        s.bars = Array.from({ length: count }, (_, i) => ({ ...last, time: last.time - (count - i - 1) * 300 }));
      });
    }
  });

  it("requires contiguous Kraken bars, the current bucket and a price within the rolling range", () => {
    rejects(btc, (s) => { s.bars[0].time -= 300; });
    rejects(btc, (s) => { s.bars.pop(); });
    rejects(btc, (s) => { s.quotes[0].price = 13; });
    rejects(btc, (s) => { s.quotes[0].eventTime = now - 1; });
  });

  it("preserves IEX session gaps and the distinction between latest trades and daily bars", () => {
    const s = snapshot(aapl);
    s.bars[0].time -= 3 * day / 1000;
    s.quotes[0].price = 13;
    s.quotes[0].eventTime = now - 3 * day;
    assert.ok(readSnapshot(s, aapl, 5, now));
    rejects(aapl, (data) => { data.quotes[0].open = 13; });
    rejects(aapl, (data) => { delete data.quotes[0].eventTime; });
    rejects(aapl, (data) => { data.quotes[0].eventTime = now; });
    rejects(aapl, (data) => { data.quotes[0].eventTime = data.evidence[0].observedAt - 7 * day - 1; });
    rejects(aapl, (data) => { data.bars[0].time -= 8 * day / 1000; });
    rejects(aapl, (data) => { data.bars[0].time += 60; });
    rejects(aapl, (data) => { data.quotes[1].volume = 0.5; });
    rejects(aapl, (data) => { data.bars[1].volume = Number.MAX_SAFE_INTEGER + 1; });
  });

  it("allows an IEX request spanning UTC midnight without accepting arbitrary start dates", () => {
    const midnight = Date.parse("2026-08-05T00:00:01Z");
    const s = snapshot(aapl, 5, midnight);
    s.evidence[1].path = s.evidence[1].path.replace("2026-07-29", "2026-07-28");
    assert.ok(readSnapshot(s, aapl, 5, midnight));
    s.evidence[1].path = s.evidence[1].path.replace("2026-07-28", "2026-07-27");
    assert.equal(readSnapshot(s, aapl, 5, midnight), null);
  });
});
