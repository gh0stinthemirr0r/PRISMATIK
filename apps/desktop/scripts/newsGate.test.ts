import assert from "node:assert/strict";
import { test } from "node:test";
import { createNewsBook } from "../paper-news.ts";
import { contextSchema, isNews, type ContextReading } from "../src/lib/context.ts";
import {
  activeFeeds, collectorInput, feedLabel, feedPlan, newsBinding, requiredFeeds, reviewFeeds,
  type FeedPlan, type ReviewFeed, type ReviewTable,
} from "../src/lib/newsGate.ts";
import { step, type Archive, type Batch } from "../src/lib/newsHistory.ts";
import { scanRequest, type PaperVotes } from "../src/lib/paperAI.ts";

const minute = 60_000;
const now = Date.parse("2026-06-10T12:46:05Z");
const observedAt = now - 2_000;
const quoteAt = now - 1_000;
const tab = "a".repeat(64);
const coverage = { total: 1000, priorHits: 80, priorTotal: 8000, bins: 8, minutes: 15 };
const votes: PaperVotes = { trend: "long", breakout: "long", reversion: "flat" };

function reading(id: ReviewFeed, changes: Partial<ContextReading> = {}): ContextReading {
  const { metric, unit } = contextSchema[id];
  const asOf = isNews(id) ? "2026-06-10T12:30:00Z" :
    id === "sec-filings" ? "2026-06-08" : id === "bls-cpi" ? "2026-05-01" : "2026-06-10T11:00:00Z";
  return { provider: id, metric, unit, value: 1, asOf, observedAt,
    hash: (reviewFeeds.indexOf(id) + 1).toString(16).padStart(64, "0"),
    ...(isNews(id) ? { coverage } : {}), ...changes };
}

function enabled(...ids: ReviewFeed[]): ReviewTable {
  const table: ReviewTable = {};
  for (const id of ids) table[id] = { on: true, attempt: observedAt, reading: reading(id) };
  return table;
}

function blocked(plan: FeedPlan) {
  assert.ok(plan.blocked);
  assert.equal(plan.wire, "");
  assert.equal(newsBinding("BTC", plan, 0, true, votes), "");
}

test("each instrument needs at least one verified primary in its own market", () => {
  for (const [symbols, choices] of [
    [["BTC"], ["gdelt", "finnhub-crypto"]],
    [["ETH", "SOL", "LINK", "AVAX"], ["finnhub-crypto"]],
    [["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"], ["gdelt-us-stocks", "finnhub-news"]],
  ] as const) {
    for (const symbol of symbols) {
      assert.deepEqual(requiredFeeds(symbol), choices);
      for (const id of reviewFeeds) {
        const plan = feedPlan(symbol, quoteAt, now, enabled(id));
        if (choices.some(choice => choice === id)) {
          assert.equal(plan.blocked, "");
          assert.equal(plan.sources[0].id, id);
        } else blocked(plan);
      }
    }
  }
  for (const symbol of ["", "btc", "DOGE", "constructor"]) {
    assert.deepEqual(requiredFeeds(symbol), []);
    blocked(feedPlan(symbol, quoteAt, now, enabled(...reviewFeeds)));
  }
});

test("only enabled, applicable evidence enters the ordered wire and label list", () => {
  const table = enabled(...[...reviewFeeds].reverse());
  const ids = (symbol: string) => feedPlan(symbol, quoteAt, now, table).sources.map(s => s.id);
  assert.equal(activeFeeds(table), reviewFeeds.join(","));
  assert.deepEqual(ids("BTC"), ["gdelt", "finnhub-crypto", "bls-cpi"]);
  assert.deepEqual(ids("ETH"), ["finnhub-crypto", "bls-cpi"]);
  const stocks = ["gdelt-us-stocks", "gdelt-us-jobs", "gdelt-us-prices", "gdelt-us-energy",
    "gdelt-us-tech", "gdelt-us-trade", "gdelt-us-weather", "finnhub-news", "bls-cpi"];
  assert.deepEqual(ids("SPY"), stocks);
  assert.deepEqual(ids("AAPL"), [...stocks, "sec-filings"]);
  table.gdelt!.on = false;
  table["bls-cpi"]!.on = false;
  table["sec-filings"]!.issue = "unavailable";
  blocked(feedPlan("AAPL", quoteAt, now, table));
  const crypto = reading("finnhub-crypto");
  const plan = feedPlan("BTC", quoteAt, now, table);
  assert.deepEqual(plan.labels, [{ id: crypto.provider, activity: "present" }]);
  assert.deepEqual(plan.sources, [{ id: crypto.provider, hash: crypto.hash, observedAt }]);
  assert.equal(plan.wire, ["finnhub-crypto", "present", observedAt, crypto.hash].join(":"));
  table["finnhub-crypto"]!.on = false;
  blocked(feedPlan("BTC", quoteAt, now, table));
});

test("coverage uses the first expiring source and the GDELT hour cutoff", () => {
  const both = enabled("gdelt", "finnhub-crypto");
  for (const [table, until] of [
    [both, observedAt + 15 * minute],
    [enabled("gdelt"), observedAt + 20 * minute],
    [enabled("finnhub-crypto"), observedAt + 15 * minute],
  ] as const) {
    const plan = feedPlan("BTC", until - 1, until - 1, table);
    assert.equal(plan.blocked, "");
    assert.equal(plan.until, until);
    blocked(feedPlan("BTC", until, until, table));
  }
  both.gdelt!.reading = reading("gdelt", { asOf: "2026-06-10T12:00:00Z" });
  const cutoff = Date.parse("2026-06-10T13:00:00Z");
  assert.equal(feedPlan("BTC", quoteAt, now, both).until, cutoff);
  blocked(feedPlan("BTC", cutoff, cutoff, both));
});

test("an expired release drops out while missing, unverified or regressing evidence blocks", () => {
  for (const id of ["bls-cpi", "sec-filings"] as const) {
    const table = enabled("finnhub-news", id);
    const ref = table[id]!;
    ref.reading = reading(id, { observedAt: now - 20 * minute + 1 });
    assert.equal(feedPlan("AAPL", quoteAt, now, table).until, now + 1);
    const after = feedPlan("AAPL", quoteAt, now + 1, table);
    assert.equal(after.blocked, "");
    assert.deepEqual(after.sources.map(s => s.id), ["finnhub-news"]);
    for (const patch of [
      { reading: undefined }, { issue: "no policy" }, { checking: true },
      { reading: reading(id), previousPeriod: "2026-06-09" },
    ]) {
      blocked(feedPlan("AAPL", quoteAt, now, { ...table, [id]: { ...ref, ...patch } }));
    }
  }
});

test("invalid quotes, future observations and malformed source payloads never produce a wire", () => {
  const table = enabled("gdelt", "finnhub-crypto");
  for (const stamp of [0, -1, NaN, Infinity, now + 1, quoteAt + 0.5, observedAt - 1]) {
    blocked(feedPlan("BTC", stamp, now, table));
  }
  blocked(feedPlan("BTC", quoteAt, NaN, table));
  assert.equal(feedPlan("BTC", observedAt, now, table).blocked, "");
  for (const change of [
    { observedAt: quoteAt + 1 }, { provider: "finnhub-news" }, { hash: "F".repeat(64) },
    { value: NaN }, { value: 1.5 }, { value: 1001 }, { asOf: "2026-06-10T12:00:00Z" },
  ]) {
    table["finnhub-crypto"]!.reading = reading("finnhub-crypto", change);
    blocked(feedPlan("BTC", quoteAt, now, table));
  }
  const stock = enabled("finnhub-news", "gdelt-us-jobs");
  for (const change of [
    { coverage: undefined }, { coverage: { ...coverage, bins: 7 } },
    { coverage: { ...coverage, priorHits: 9 } }, { coverage: { ...coverage, total: 0 } },
    { asOf: "2026-06-10T12:45:00Z" },
  ]) {
    stock["gdelt-us-jobs"]!.reading = reading("gdelt-us-jobs", change);
    blocked(feedPlan("SPY", quoteAt, now, stock));
  }
});

test("elevated attention and new release periods exclude a clear acknowledgment", () => {
  for (const [value, activity] of [[0, "quiet"], [9, "below_prior"], [10, "present"], [19, "above_prior"], [20, "elevated"]] as const) {
    assert.equal(feedLabel(reading("gdelt", { value })), activity);
  }
  assert.equal(feedLabel(reading("finnhub-crypto", { value: 0 })), "quiet");
  assert.equal(feedLabel(reading("finnhub-news", { value: 1000 })), "present");
  const cpi = reading("bls-cpi");
  assert.equal(feedLabel(cpi), "baseline");
  assert.equal(feedLabel(cpi, cpi.asOf!), "unchanged");
  assert.equal(feedLabel(cpi, "2026-04-01"), "new_period");
  assert.equal(feedLabel(cpi, "2026-06-01"), undefined);
  const table = enabled("gdelt", "bls-cpi");
  table.gdelt!.reading = reading("gdelt", { value: 20 });
  table["bls-cpi"]!.previousPeriod = "2026-04-01";
  const plan = feedPlan("BTC", quoteAt, now, table);
  assert.equal(plan.blocked, "");
  const request = scanRequest(plan.labels, votes);
  const ack = "ack=gdelt:elevated,bls-cpi:new_period";
  assert.equal(request.parse(ack + "|clear|routine_coverage|trend|trend_rule"), null);
  assert.equal(request.parse(ack + "|hold|event_risk")?.verdict, "hold");
});

test("consent binds the symbol, model, exact evidence and only votes shared with the reviewer", () => {
  const plan = feedPlan("SPY", quoteAt, now, enabled("finnhub-news"));
  const binding = newsBinding("SPY", plan, 0, true, votes);
  assert.ok(binding);
  assert.equal(newsBinding("SPY", plan, 0, true, null), "");
  assert.equal(newsBinding("SPY", { ...plan, wire: "" }, 0, true, votes), "");
  const other: PaperVotes = { ...votes, trend: "flat" };
  assert.notEqual(newsBinding("SPY", plan, 0, true, other), binding);
  assert.notEqual(newsBinding("AAPL", plan, 0, true, votes), binding);
  assert.notEqual(newsBinding("SPY", plan, 1, true, votes), binding);
  assert.notEqual(newsBinding("SPY", { ...plan, wire: plan.wire + "x" }, 0, true, votes), binding);
  const logic = newsBinding("SPY", plan, 0, false, votes);
  assert.ok(logic);
  assert.notEqual(logic, binding);
  assert.equal(newsBinding("SPY", plan, 0, false, other), logic);
});

test("the server requires canonical feed lists and an exact per-tab provider observation", () => {
  const book = createNewsBook(() => now);
  const id = "finnhub-crypto";
  const { wire } = feedPlan("ETH", quoteAt, now, enabled(id));
  assert.throws(() => book.enable("bad-tab", id), /denied/);
  for (const list of ["unknown", "gdelt-tone", "finnhub", id + "," + id, id + ",gdelt", id + ","]) {
    assert.throws(() => book.enable(tab, list), /invalid/);
  }
  book.enable(tab, id);
  book.observe(tab, "bypass", reading(id));
  assert.throws(() => book.check(tab, "ETH", quoteAt, wire), /newsChanged/);
  book.observe(tab, id, reading(id));
  const other = "b".repeat(64);
  assert.throws(() => book.check(other, "ETH", quoteAt, wire), /news/);
  book.enable(other, id);
  assert.throws(() => book.check(other, "ETH", quoteAt, wire), /newsChanged/);
  for (const invalid of [undefined, "", {}, wire.replace("present", "quiet"), wire + "x"]) {
    assert.throws(() => book.check(tab, "ETH", quoteAt, invalid), /news/);
  }
  assert.throws(() => book.check(tab, "SPY", quoteAt, wire), /newsChanged/);
  const confirmed = book.check(tab, "ETH", quoteAt, wire);
  book.enable(tab, id);
  book.observe(tab, id, reading(id));
  assert.deepEqual(book.check(tab, "ETH", quoteAt, wire, confirmed.revision), confirmed);
  book.enable(tab, "");
  assert.throws(() => book.check(tab, "ETH", quoteAt, wire), /newsChanged/);
  book.enable(tab, id);
  assert.throws(() => book.check(tab, "ETH", quoteAt, wire, confirmed.revision), /newsChanged/);
});

test("failed checks, rolled-back observations and expired sources invalidate prior consent", () => {
  const id = "finnhub-news";
  const plan = feedPlan("SPY", quoteAt, now, enabled(id));
  let clock = now;
  const book = createNewsBook(() => clock);
  book.enable(tab, id);
  book.observe(tab, id, reading(id));
  const check = (revision?: number) => book.check(tab, "SPY", quoteAt, plan.wire, revision);
  for (const invalid of [
    undefined, reading(id, { observedAt: now + 1 }), reading(id, { observedAt: observedAt - 1 }),
    reading(id, { hash: "bad" }), reading("finnhub-crypto"),
  ]) {
    const previous = check();
    book.observe(tab, id, invalid);
    assert.throws(() => check(), /newsChanged/);
    book.observe(tab, id, reading(id));
    assert.throws(() => check(previous.revision), /newsChanged/);
    assert.ok(check().revision > previous.revision);
  }
  const latest = check();
  clock = plan.until;
  assert.throws(() => check(latest.revision), /newsChanged/);
});

test("withdrawing and restoring the same collector batch cannot revive a reviewed ticket", () => {
  const book = createNewsBook(() => now);
  const row = reading("gdelt");
  const batch: Batch = {
    id: "gdelt", hash: row.hash, observedAt,
    bins: Array.from({ length: 9 }, (_, i) => ({
      at: Date.parse(row.asOf!) - (8 - i) * step, value: i === 8 ? 1 : 10, total: 1000,
    })),
  };
  const archive: Archive = {
    status: {
      start: now - minute, until: now + minute, attempts: 1, successes: 1, failures: 0,
      source: "gdelt", last: observedAt, next: now + minute, heartbeat: now, status: "ok",
    },
    records: [batch], head: "c".repeat(64), root: "d".repeat(64), count: 1,
  };
  book.enable(tab, "gdelt");
  const wire = feedPlan("BTC", quoteAt, now, enabled("gdelt")).wire;
  const check = (revision?: number) => book.check(tab, "BTC", quoteAt, wire, revision);
  book.archive(tab, archive);
  const first = check();
  assert.equal(first.until, archive.status!.until);
  const changed = (change: Partial<NonNullable<Archive["status"]>>) =>
    collectorInput({ ...archive, status: { ...archive.status!, ...change } }, "gdelt", now);
  assert.equal(changed({ start: observedAt + 1 }), undefined);
  assert.equal(changed({ last: now, status: "busy" }), undefined);
  assert.equal(changed({ heartbeat: now - 65_000 }), undefined);
  assert.equal(changed({ heartbeat: now - 55_000 })?.collectorUntil, now + 10_000);
  book.archive(tab, archive);
  assert.deepEqual(check(first.revision), first);
  book.archive(tab, null);
  assert.throws(() => check(first.revision), /newsChanged/);
  book.archive(tab, archive);
  assert.throws(() => check(first.revision), /newsChanged/);
  assert.ok(check().revision > first.revision);
});
