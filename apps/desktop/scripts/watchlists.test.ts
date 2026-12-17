import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { instruments, maxAge, sources, type Market } from "../src/lib/markets.ts";
import {
  activeList, createWatchlists, emptyWatch, maxItems, maxLists, searchWatch, watchId, type WatchItem,
} from "../src/lib/watchlists.ts";
import { discoverWatch, watchQuotes, type WatchRows } from "../src/lib/watchLive.ts";
import { readCatalog, readWatchQuotes, validSymbol, validSymbols } from "../src/lib/watchWire.ts";

const now = Date.UTC(2026, 11, 16, 18);
const oldKey = "prismatik:watchlist:v1";
const key = "prismatik:watchlists:v2";
const cryptoItem = (symbol: string): WatchItem => ({ market: "crypto", symbol });
const stock = (symbol: string): WatchItem => ({ market: "stocks", symbol });
const all = { crypto: true, stocks: true };
function storage() {
  const values = new Map<string, string>();
  const listeners = new Set<(key: string | null) => void>();
  return {
    values, listeners,
    host: {
      read: (key: string) => values.get(key) ?? null,
      write: (key: string, value: string) => { values.set(key, value); },
      listen(cb: (key: string | null) => void) {
        listeners.add(cb);
        return () => { listeners.delete(cb); };
      },
    },
    change: (key: string | null) => { for (const notify of listeners) notify(key); },
  };
}
function wire(market: Market, symbols: string[], time = now, discover = false) {
  const pairs = symbols.map(s => (s === "BTC" ? "XBT" : s === "DOGE" ? "XDG" : s) + "USD");
  const path = market === "stocks" ? "/v2/stocks/snapshots?symbols=" + symbols.join(",") + "&feed=iex"
    : discover ? "/0/public/AssetPairs" : "/0/public/Ticker?pair=" + pairs.join(",");
  return {
    provider: sources[market], retrievedAt: time,
    evidence: [{ hash: "a".repeat(64), path, observedAt: time }],
  };
}
function catalog(symbols: string[], time = now) {
  return { ...wire("crypto", symbols, time, true), symbols };
}
function batch(market: Market, symbols: string[], time = now) {
  return { ...wire(market, symbols, time), quotes: symbols.map(symbol => ({
    symbol, price: 2, open: 1, low: 1, high: 3, volume: 1, ...(market === "stocks" ? { eventTime: time } : {}),
  })) };
}
function timers(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let time = now;
  return {
    clock: () => time,
    async advance(ms: number) { time += ms; t.mock.timers.tick(ms); await flush(); },
  };
}

test("home stars and named lists share market-qualified IDs without persisting quotes or feed state", () => {
  const local = storage();
  local.values.set(oldKey, JSON.stringify(["AAPL", "BTC", "BTC", "untrusted"]));
  const book = createWatchlists(local.host);
  let state = emptyWatch();
  const off = book.mount(s => state = s);
  assert.deepEqual(activeList(state).items.map(watchId), ["stocks:AAPL", "crypto:BTC"]);
  assert.ok(book.rename("Changed"));
  assert.ok(book.removeList());
  assert.equal(book.toggle(stock("BTC")), "");
  assert.equal(book.toggle({ ...stock("BRK.B"), price: 100 } as WatchItem), "");
  assert.equal(book.create("  Energy  & Tech "), "");
  const savedId = state.active;
  assert.equal(activeList(state).name, "Energy & Tech");
  assert.ok(book.create("ENERGY & TECH"));
  assert.ok(book.rename("  "));
  assert.ok(book.rename("a\u202e.json"));
  assert.ok(book.rename("x".repeat(41)));
  assert.equal(book.rename("Components"), "");
  assert.equal(book.toggle(cryptoItem("XBT")), "Invalid instrument.");
  assert.equal(book.toggle(stock("AMD")), "");
  assert.equal(book.star("AAPL"), "");
  assert.equal(state.active, savedId);
  assert.deepEqual(JSON.parse(local.values.get(oldKey)!), ["BTC"]);
  assert.doesNotMatch(local.values.get(key)!, /price|quote|100\.0|feed|token|subscription/i);
  local.values.set(oldKey, JSON.stringify(["MSFT"]));
  local.change(oldKey);
  assert.deepEqual(state.lists[0].items.map(watchId), ["stocks:BTC", "stocks:BRK.B", "stocks:MSFT"]);
  const other = createWatchlists(local.host);
  const stop = other.mount(() => {});
  assert.equal(other.select(savedId), "");
  assert.equal(other.rename("Industrials"), "");
  local.change(key);
  assert.equal(activeList(state).name, "Industrials");
  assert.equal(book.toggle(stock("AMD")), "");
  assert.equal(activeList(state).items.length, 0);
  assert.equal(book.removeList(), "");
  assert.equal(state.active, "favorites");
  assert.ok(book.select(savedId));
  off();
  stop();
  assert.equal(local.listeners.size, 0);
});

test("only an explicit active-list subscription resumes, with a fresh first quote on reopen", async t => {
  const local = storage();
  const book = createWatchlists(local.host);
  let state = emptyWatch();
  const close = book.mount(s => state = s);
  assert.ok(book.setSubscription("favorites", true));
  assert.equal(book.create("Exchange"), "");
  const id = state.active;
  book.toggle(stock("MSFT"));
  assert.equal(state.subscription, undefined);
  assert.ok(book.setSubscription("favorites", true));
  assert.equal(book.setSubscription(id, true), "");
  book.rename("Nasdaq");
  assert.equal(state.subscription, id);
  close();

  const saved = JSON.parse(local.values.get(key)!);
  assert.equal(saved.subscription, id);
  assert.deepEqual(Object.keys(saved).sort(), ["active", "lists", "subscription"]);
  assert.doesNotMatch(local.values.get(key)!, /price|quote|history|token|hash|feed|observedAt/i);
  const reopened = createWatchlists(local.host);
  const off = reopened.mount(s => state = s);
  assert.equal(state.subscription, state.active);
  const time = timers(t);
  const calls: string[] = [];
  let rows: WatchRows = {};
  const stop = watchQuotes(activeList(state).items, all, value => rows = value, {
    clock:time.clock, visibility:null,
    request:async path => { calls.push(path); return batch("stocks", ["MSFT"]); },
  });
  assert.deepEqual(calls, []);
  assert.equal(rows["stocks:MSFT"].status, "loading");
  await time.advance(0);
  assert.deepEqual(calls, ["stocks/quotes/MSFT"]);
  assert.equal(rows["stocks:MSFT"].status, "ready");
  stop();
  await time.advance(60_000);
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(saved), local.values.get(key));
  assert.equal(reopened.setSubscription(id, false), "");
  off();
  const afterPause = createWatchlists(local.host);
  const quit = afterPause.mount(s => state = s);
  assert.equal(state.active, id);
  assert.equal(state.subscription, undefined);
  quit();
});

test("switch, delete and empty permanently clear the saved list subscription", () => {
  const local = storage();
  const book = createWatchlists(local.host);
  let state = emptyWatch();
  const close = book.mount(s => state = s);
  book.star("ETH");
  book.create("Local");
  const id = state.active;
  book.toggle(stock("AMD"));
  book.setSubscription(id, true);
  book.select("favorites");
  book.select(id);
  assert.equal(state.subscription, undefined);
  book.setSubscription(id, true);
  book.toggle(stock("AMD"));
  book.toggle(stock("AMD"));
  assert.equal(state.subscription, undefined);
  book.setSubscription(id, true);
  book.removeList();
  assert.equal(state.subscription, undefined);
  assert.equal(JSON.parse(local.values.get(key)!).subscription, undefined);
  book.setSubscription("favorites", true);
  book.star("ETH");
  book.star("ETH");
  assert.equal(state.subscription, undefined);
  // A malformed or mismatched ID can never select another list.
  const corrupt = { ...JSON.parse(local.values.get(key)!), subscription:id };
  local.values.set(key, JSON.stringify(corrupt));
  local.change(key);
  assert.equal(state.subscription, undefined);
  close();
});

test("denied storage, invalid saved rows and list bounds fail safely", () => {
  const local = storage();
  local.values.set(key, JSON.stringify({ lists: [{ id: "favorites", ids: [
    "stocks:AMD", "stocks:AMD", "stocks:../", "crypto:USD", "other:BTC", "crypto:BTC:ETH",
  ] }], active: "unknown" }));
  const book = createWatchlists({ ...local.host, write: () => { throw Error("quota"); } });
  let state = emptyWatch();
  const off = book.mount(s => state = s);
  assert.deepEqual(activeList(state).items, [stock("AMD")]);
  assert.equal(book.create("Large"), "");
  assert.equal(state.ephemeral, true);
  for (let i = 0; i < maxItems; ++i) assert.equal(book.toggle(cryptoItem("T" + i)), "");
  assert.ok(book.toggle(stock("A")));
  local.change(null);
  off();
  const stop = book.mount(s => state = s);
  assert.equal(activeList(state).items.length, maxItems);
  for (let i = 2; i < maxLists; ++i) assert.equal(book.create("Set " + i), "");
  assert.ok(book.create("Overflow"));
  stop();
  const privateBook = createWatchlists({ ...local.host, read: () => { throw Error("private mode"); } });
  const quit = privateBook.mount(s => state = s);
  assert.equal(state.ephemeral, true);
  assert.equal(privateBook.star("BTC"), "");
  assert.deepEqual(activeList(state).items, [cryptoItem("BTC")]);
  quit();
});

test("local search ranks only supplied candidates and recognizes display aliases and names", () => {
  const items = [...instruments, stock("BTC"), cryptoItem("DOGE"), cryptoItem("BTC"), stock("MS")];
  assert.deepEqual(searchWatch("ms", items).map(watchId), ["stocks:MS", "stocks:MSFT"]);
  assert.deepEqual(searchWatch("xbt", items).map(watchId), ["crypto:BTC"]);
  assert.deepEqual(searchWatch("xdg", items).map(watchId), ["crypto:DOGE"]);
  assert.deepEqual(searchWatch("ethereum", items).map(watchId), ["crypto:ETH"]);
  assert.equal(searchWatch("", items, 2).length, 2);
  assert.equal(searchWatch("BTC", items).length, 2);
  assert.equal(searchWatch("BTC", []).length, 0);
});

test("directory, quote and exact lookup decoders reject cross-market fields, tampering and stale replies", () => {
  const ids = ["BTC", "DOGE"];
  const list = catalog(ids);
  assert.ok(readCatalog(list, "crypto", now));
  for (const symbols of [[], ["DOGE", "BTC"], ["BTC", "BTC"], ["XBT"], ["XDG"], ["USD"], ["btc"]]) {
    assert.equal(readCatalog({ ...list, symbols }, "crypto", now), null);
  }
  for (const bad of ["../", "B.A.B", "NAMES.ZZ", "X\nY", "TOOLONG", "A%00", "A1", "A,B"]) {
    assert.equal(validSymbol("stocks", bad), false);
  }
  assert.ok(validSymbol("stocks", "BRK.B"));
  assert.ok(validSymbol("crypto", "1INCH"));
  assert.equal(validSymbols("crypto", Array.from({ length: 21 }, (_, i) => "T" + i)), false);
  assert.equal(validSymbols("stocks", ["A", "A"]), false);
  const q = batch("crypto", ids);
  assert.ok(readWatchQuotes(q, "crypto", ids, now));
  assert.equal(readWatchQuotes(q, "crypto", ids, now + maxAge), null);
  assert.equal(readWatchQuotes(q, "crypto", ids, now - 1), null);
  assert.equal(readWatchQuotes(q, "stocks", ids, now), null);
  const [first, last] = q.quotes;
  for (const bad of [
    { extra: 1 }, { evidence: [{ ...q.evidence[0], observedAt: now - 1 }] },
    { evidence: [{ ...q.evidence[0], path: "/0/public/Ticker?pair=BTCUSD,DOGEUSD" }] },
    { evidence: [{ ...q.evidence[0], hash: "z".repeat(64) }] }, { quotes: [last] },
    { quotes: [last, first] }, { quotes: [first, first] }, { quotes: [{ ...first, eventTime: now }, last] },
    { quotes: [{ ...first, price: 0 }, last] }, { quotes: [{ ...first, volume: Infinity }, last] },
  ]) assert.equal(readWatchQuotes({ ...q, ...bad }, "crypto", ids, now), null);
  const us = ["AMD", "BRK.B"];
  const partial = batch("stocks", us);
  partial.quotes.shift();
  assert.ok(readWatchQuotes(partial, "stocks", us, now));
  for (const change of [{ eventTime: now + 1 }, { eventTime: now - 604_800_001 }, { volume: 1.5 }, { symbol: "A" }]) {
    assert.equal(readWatchQuotes({ ...partial, quotes: [{ ...partial.quotes[0], ...change }] }, "stocks", us, now), null);
  }
});

test("discovery checks the feed switch, exact ticker, evidence binding and cancellation", async () => {
  const calls: string[] = [];
  const runtime = { clock: () => now, request: async (path: string) => {
    calls.push(path);
    return path === "crypto/catalog" ? catalog(["BTC", "ETH"]) : { ...wire("stocks", ["BRK.B"]), symbols: ["BRK.B"] };
  } };
  const { signal } = new AbortController();
  assert.equal(await discoverWatch("crypto", "", false, signal, runtime), "disabled");
  assert.equal(await discoverWatch("stocks", "AAPL,MSFT", true, signal, runtime), "invalid");
  assert.deepEqual(calls, []);
  assert.deepEqual(await discoverWatch("crypto", "btc", true, signal, runtime), [cryptoItem("BTC"), cryptoItem("ETH")]);
  assert.deepEqual(await discoverWatch("stocks", " brk.b ", true, signal, runtime), [stock("BRK.B")]);
  assert.equal(await discoverWatch("stocks", "AMD", true, signal, runtime), "data");
  assert.deepEqual(calls, ["crypto/catalog", "stocks/catalog/BRK.B", "stocks/catalog/AMD"]);
  const controller = new AbortController();
  const result = discoverWatch("crypto", "", true, controller.signal, runtime);
  controller.abort();
  assert.equal(await result, "unavailable");
});

test("subscription discovers Kraken first, filters absent symbols, and recovers a restarted worker only once", async t => {
  const { clock, advance } = timers(t);
  const requests: string[] = [];
  let rows: WatchRows = {};
  const stop = watchQuotes([cryptoItem("BTC"), cryptoItem("NOPE"), stock("MSFT")],
    { crypto: true, stocks: false }, state => rows = state, { clock, request: async path => {
      requests.push(path);
      return path === "crypto/catalog" ? catalog(["BTC"], clock()) : { error: "catalog" };
    } });
  await advance(0);
  assert.equal(rows["stocks:MSFT"].status, "disabled");
  assert.equal(rows["crypto:NOPE"].status, "missing");
  await advance(1499);
  assert.deepEqual(requests, ["crypto/catalog"]);
  await advance(1);
  await advance(2500);
  await advance(2500);
  await advance(120_000);
  assert.deepEqual(requests, ["crypto/catalog", "crypto/quotes/BTC", "crypto/catalog", "crypto/quotes/BTC"]);
  assert.equal(rows["crypto:BTC"].status, "error");
  stop();
});

test("bounded rotations keep one in-flight call, hard-expire stale trades, and ignore late replies after stop", async t => {
  const { clock, advance } = timers(t);
  const items = Array.from({ length: 21 }, (_, i) => stock("T" + String.fromCharCode(65 + i)));
  const requests: { path: string; signal: AbortSignal }[] = [];
  let rows: WatchRows = {}, finish!: (data: unknown) => void;
  const stop = watchQuotes([...items, items[0]], all, state => rows = state, { clock, request: async (path, signal) => {
    requests.push({ path, signal });
    if (requests.length > 1) return new Promise(resolve => { finish = resolve; });
    const value = batch("stocks", path.split("/")[2].split(","), clock());
    value.quotes.shift();
    value.quotes[0].eventTime = now - maxAge + 1;
    return value;
  } });
  await advance(0);
  assert.equal(requests[0].path.split(",").length, 20);
  assert.equal(rows["stocks:TA"].status, "missing");
  assert.equal(rows["stocks:TB"].status, "ready");
  await advance(1);
  assert.equal(rows["stocks:TB"].status, "stale");
  assert.equal(rows["stocks:TB"].quote, undefined);
  await advance(7499);
  assert.equal(requests[1].path, "stocks/quotes/TU");
  await advance(120_000);
  assert.equal(rows["stocks:TC"].status, "stale");
  assert.equal(requests.length, 2);
  stop();
  assert.ok(requests[1].signal.aborted);
  const previous = rows;
  finish(batch("stocks", ["TU"], clock()));
  await advance(120_000);
  assert.equal(rows, previous);
  assert.equal(requests.length, 2);
});

test("busy backoff is bounded and terminal policy failures release every timer", async t => {
  const { advance } = timers(t);
  const calls: string[] = [];
  let rows: WatchRows = {};
  const stop = watchQuotes([stock("AMD")], all, state => rows = state, { request: async path => {
    calls.push(path);
    return { error: calls.length <= 6 ? "busy" : "policy" };
  } });
  await advance(0);
  for (const wait of [5000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
    const count = calls.length;
    assert.equal(rows["stocks:AMD"].status, "busy");
    await advance(wait - 1);
    assert.equal(calls.length, count);
    await advance(1);
    assert.equal(calls.length, count + 1);
  }
  assert.equal(rows["stocks:AMD"].issue, "policy");
  await advance(120_000);
  assert.equal(calls.length, 7);
  stop();
});

test("a hidden tab clears the view, aborts both markets and resumes only visible, active items", async t => {
  const { clock, advance } = timers(t);
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const signals: AbortSignal[] = [];
  let rows: WatchRows = {};
  const stop = watchQuotes([stock("AMD"), cryptoItem("BTC")], all, state => rows = state, {
    clock, visibility: doc as unknown as Document, request: async (path, signal) => {
      signals.push(signal);
      return path === "crypto/catalog" ? catalog(["BTC"], clock()) : batch("stocks", ["AMD"], clock());
    },
  });
  await advance(0);
  assert.equal(signals.length, 2);
  assert.equal(rows["stocks:AMD"].status, "ready");
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(rows, {});
  assert.ok(signals.every(s => s.aborted));
  await advance(60_000);
  assert.equal(signals.length, 2);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  await advance(0);
  assert.equal(signals.length, 4);
  stop();
  doc.dispatchEvent(new Event("visibilitychange"));
  await advance(60_000);
  assert.equal(signals.length, 4);
});
