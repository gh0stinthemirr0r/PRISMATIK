import assert from "node:assert/strict";
import { test } from "node:test";
import type { PaperAccount, PaperReceipt } from "../src/lib/paper.ts";
import {
  compareDeclines, pairTrades, reconcilePerformance, summarize, type PerformanceRow,
} from "../src/lib/paperPerformance.ts";

// Synthetic oldest-first ledger projections. No system clock or account files.
function row(n: number, fields: Partial<PerformanceRow> = {}): PerformanceRow {
  return {
    id: n.toString(16).padStart(64, "0"), at: 1_800_000_000_000 + n, symbol: "BTC",
    side: "buy", source: "logic", rule: "trend", interval: 5, status: "filled",
    priceMicros: 100_000_000, amountCents: 10_000, feeCents: 5, realizedCents: 0, ...fields,
  };
}

function close(n: number, fields: Partial<PerformanceRow> = {}): PerformanceRow {
  return row(n, { side: "sell", priceMicros: 110_000_000, amountCents: 11_000,
    feeCents: 6, realizedCents: 989, ...fields });
}

function decline(n: number, alternativeMicros?: number, fields: Partial<PerformanceRow> = {}): PerformanceRow {
  return row(n, { status: "declined", amountCents: 0, feeCents: 0, priceMicros: 0, alternativeMicros, ...fields });
}

function receipt(r: PerformanceRow): PaperReceipt {
  return { ...r, quantity: r.status === "filled" ? 100_000_000 : 0, reason: "", evidence: r.id, tickerHash: r.id,
    barsHash: r.id, observedAt: r.at, barEnd: r.at, expiresAt: r.at + 1, budgetCents: 0 };
}

test("pairs the whole book before attributing both fees and P&L to entry cohorts", () => {
  const rows = [
    row(1, { source: "openai", model: "first" }),
    row(2, { symbol: "ETH", rule: "breakout" }),
    close(3, { symbol: "ETH", rule: "reversion" }),
    close(4, { source: "openai", model: "second" }),
    row(5), close(6, { source: "openai" }),
    row(7), close(8, { interval: 15 }), row(9),
  ];
  const copy = structuredClone(rows);
  const trades = pairTrades(rows);
  assert.deepEqual(rows, copy);
  assert.deepEqual(trades.map(t => t.entry.id), [rows[1].id, rows[0].id, rows[4].id, rows[6].id]);
  assert.deepEqual(trades.map(t => t.mixedExit), [true, true, true, false]);
  const ai = trades.filter(t => t.entry.source === "openai");
  assert.equal(ai.length, 1);
  assert.equal(ai[0].entry.model, "first");
  assert.equal(ai[0].exit.model, "second");
  assert.equal(ai[0].costCents, 10_005);
  assert.equal(ai[0].feesCents, 11);
  assert.equal(ai[0].netCents, 989);
  assert.ok(Math.abs(ai[0].returnPct - 98900 / 10005) < 1e-12);
  assert.equal(summarize(trades.filter(t => t.entry.rule === "breakout")).netCents, 989);
});

test("summarizes equally weighted net returns with sample deviation and drawdown from zero", () => {
  const result = (values: number[]) => summarize(pairTrades(values.flatMap((net, i) => [
    row(2 * i + 1, { amountCents: 9995 }),
    close(2 * i + 2, { amountCents: 10005 + net, feeCents: 5, realizedCents: net }),
  ])));
  const summary = result([-200, 100, 300, -100, 400]);
  assert.equal(summary.closed, 5);
  assert.equal(summary.netCents, 500);
  assert.equal(summary.wins, 3);
  assert.equal(summary.winRatePct, 60);
  assert.equal(summary.meanReturnPct, 1);
  assert.ok(Math.abs(summary.meanOverSd! - 1 / Math.sqrt(6.5)) < 1e-12);
  assert.deepEqual(summary.series.map(p => p.netCents), [-200, -100, 200, 100, 500]);
  assert.deepEqual(summary.series.map(p => p.drawdownCents), [200, 100, 0, 100, 0]);
  assert.equal(summary.maxDrawdownCents, 200);
  assert.equal(result([500, -200, -300, 500]).maxDrawdownCents, 500);
  assert.equal(result([0, 50, 0, -20]).meanOverSd, null);
  assert.equal(result([50, 50, 50, 50, 50]).meanOverSd, null);
  assert.equal(result([0]).winRatePct, 0);
  assert.deepEqual(result([]), { netCents: 0, closed: 0, wins: 0, maxDrawdownCents: 0, series: [],
    meanReturnPct: null, winRatePct: null, meanOverSd: null });
});

test("compares declined prices to the first same-symbol, same-side fill before any filter", () => {
  const rows = [
    decline(1), decline(2, 80_000_000), row(3, { symbol: "ETH" }),
    decline(4, undefined, { status: "rejected" }), decline(5, 125_000_000), row(6, { source: "openai" }),
    decline(7, 125_000_000, { side: "sell" }), decline(8, 100_000_000, { side: "sell" }),
    close(9), decline(10, 130_000_000),
  ];
  const comparisons = compareDeclines(rows);
  assert.deepEqual(comparisons.map(c => c.status), ["legacy", "matched", "matched", "matched", "matched", "unresolved"]);
  assert.deepEqual(comparisons.map(c => c.advantagePct), [null, 25, -20, 12, -10, null]);
  assert.deepEqual(comparisons.map(c => c.fill?.id), [undefined, rows[5].id, rows[5].id, rows[8].id, rows[8].id, undefined]);
  assert.equal(comparisons[1].fill?.source, "openai");
  assert.equal(comparisons[1].decline.source, "logic");
});

test("does not skip the first matching fill on a wall-clock tie or reversal", () => {
  const first = decline(1, 90_000_000);
  for (const at of [first.at, first.at - 1]) {
    const rows = [first, row(2, { at }), close(3), row(4)];
    assert.deepEqual(compareDeclines(rows), [
      { decline: first, fill: null, status: "unresolved", advantagePct: null },
    ]);
  }
  assert.equal(compareDeclines([first, row(2, { priceMicros: 90_000_000 })])[0].advantagePct, 0);
});

test("reconciles all fills beyond the latest 50 receipts and keeps open costs out of realized results", () => {
  const rows = [row(1), ...Array.from({ length: 75 }, (_, i) => decline(i + 2, 100_000_000)), close(77), row(78)];
  const account: PaperAccount = {
    root: "a".repeat(64), count: rows.length, cashCents: 10_000_000 + 989 - 10005,
    realizedCents: 989, feesCents: 16, history: rows.slice(-50).reverse().map(receipt),
    positions: [{ symbol: "BTC", costCents: 10005, priceMicros: 100_000_000, quantity: 100_000_000 }],
  };
  assert.ok(reconcilePerformance(rows, account));
  assert.equal(pairTrades(rows).length, 1);
  for (const change of [
    { count: 50 }, { realizedCents: 990 }, { feesCents: 11 }, { cashCents: account.cashCents + 1 },
    { positions: [] }, { positions: [{ ...account.positions[0], costCents: 10000 }] },
    { positions: [{ ...account.positions[0], quantity: 1 }] },
    { history: account.history.slice().reverse() },
    { history: account.history.map((r, i) => i === 3 ? { ...r, alternativeMicros: 1 } : r) },
  ]) assert.equal(reconcilePerformance(rows, { ...account, ...change }), false);
  assert.equal(reconcilePerformance(rows.slice(-50), account), false);
});

test("fails closed on corrupt row fields, duplicate IDs, impossible positions and arithmetic mismatches", () => {
  for (const rows of [
    [row(1, { amountCents: 1.5 })], [row(1, { priceMicros: Infinity })], [row(1, { at: NaN })],
    [row(1, { symbol: "UNKNOWN" })], [row(1, { source: "logic", model: "unexpected" })],
    [row(1, { model: "invalid\n", source: "openai" })], [row(1, { feeCents: -1 })],
    [row(1, { realizedCents: 1 })], [row(1, { alternativeMicros: 1 })],
    [decline(1, -1)], [decline(1, 1, { amountCents: 1 })], [decline(1), decline(1)],
  ]) {
    assert.throws(() => pairTrades(rows));
    assert.throws(() => compareDeclines(rows));
  }
  for (const rows of [
    [close(1)], [row(1), row(2)], [row(1), close(2, { realizedCents: 990 })],
    [row(1, { amountCents: Number.MAX_SAFE_INTEGER })],
  ]) assert.throws(() => pairTrades(rows));
});
