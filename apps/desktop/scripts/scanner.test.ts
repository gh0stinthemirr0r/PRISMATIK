import assert from "node:assert/strict";
import { test } from "node:test";
import { agreement, comparePriority, defaultLimits, riskBlock, validLimits, type ScanLimits } from "../src/lib/scanner.ts";
import type { PaperAccount, PaperPosition } from "../src/lib/paper.ts";
import type { PaperSignal } from "../src/lib/paperSignal.ts";

function position(symbol: string): PaperPosition {
  return { symbol, quantity: symbol === "BTC" ? 100_000_000 : 1, priceMicros: 100_050_000, costCents: 10_011 };
}

function account(...symbols: string[]): PaperAccount {
  return {
    cashCents: 10_000_000, feesCents: 0, realizedCents: 0, positions: symbols.map(position),
    count: symbols.length, history: [], root: "0".repeat(64),
  };
}

function signal(action: PaperSignal["action"], votes = 2, priceMicros = 100_000_000): PaperSignal {
  const ids = ["trend", "breakout", "reversion"] as const;
  return {
    action, priceMicros, status: "ready", reason: "Synthetic", closeAt: 1_800_000_000_000, expiresAt: 1_800_000_045_000,
    rows: ids.map((id, i) => ({
      id, name: id, state: (i < votes) === (action === "buy") ? "long" : "flat",
      metric: "Close", value: 100, comparison: ">", reference: "Level", threshold: 90,
    })),
  };
}

test("limits accept just four own integer properties within their inclusive bounds", () => {
  assert.deepEqual(defaultLimits, { budgetCents: 100_000, maxCostCents: 2_500_000, maxPositions: 5, minVotes: 2 });
  const upper = { budgetCents: 1_000_000, maxCostCents: 10_000_000, maxPositions: 11, minVotes: 3 };
  assert.ok(validLimits(defaultLimits));
  assert.ok(validLimits(upper));
  assert.ok(validLimits({ budgetCents: 1, maxCostCents: 1, maxPositions: 1, minVotes: 1 }));
  for (const [key, max] of Object.entries(upper)) {
    for (const bad of [0, -1, max + 1, 1.5, NaN, Infinity, "1", true, undefined]) {
      assert.equal(validLimits({ ...defaultLimits, [key]: bad }), false, key);
    }
  }
  let invoked = false;
  for (const input of [
    undefined, null, [], {}, Object.create(defaultLimits),
    Object.assign(Object.create({ token: "x" }), defaultLimits), { ...defaultLimits, extra: 1 },
    { ...defaultLimits, [Symbol("hidden")]: 1 }, Object.defineProperty({ ...defaultLimits }, "hidden", { value: 1 }),
    Object.defineProperty({ ...defaultLimits }, "minVotes", { get() { invoked = true; return 2; } }),
  ]) {
    assert.equal(validLimits(input as ScanLimits), false);
    assert.ok(riskBlock(account(), signal("buy"), input as ScanLimits, "BTC"));
  }
  assert.equal(invoked, false);
});

test("agreement requires one vote from each active rule and follows the proposed direction", () => {
  for (const action of ["buy", "sell"] as const) {
    for (const votes of [0, 1, 2, 3]) {
      const proposal = signal(action, votes);
      proposal.rows.reverse();
      assert.equal(agreement(proposal), votes);
      const book = action === "buy" ? account() : account("AAPL");
      for (const minVotes of [1, 2]) {
        assert.equal(!riskBlock(book, proposal, { ...defaultLimits, minVotes }, "AAPL"), votes >= minVotes);
      }
    }
  }
  assert.equal(agreement(signal("wait")), 0);
  const bad = signal("buy", 3);
  bad.rows[1] = bad.rows[0];
  assert.equal(agreement(bad), 0);
  assert.ok(riskBlock(account(), bad, defaultLimits, "BTC"));
});

test("legacy three-vote limits remain readable but never silently drop to two", () => {
  const limits = { ...defaultLimits, minVotes: 3 };
  assert.ok(validLimits(limits));
  for (const action of ["buy", "sell"] as const) {
    const book = action === "buy" ? account() : account("BTC");
    for (const count of [1, 2, 3]) {
      assert.match(riskBlock(book, signal(action, count), limits, "BTC"), /Three votes cannot agree/);
    }
  }
});

test("whole-share minimum matches integer slippage and fee rounding in paper_desk", () => {
  // [quote micros, minimum entry cents]. Each boundary includes both 5 bp charges.
  for (const [quote, min] of [[100_000_000, 10_011], [100_000_001, 10_012], [19_990_000, 2_001]]) {
    const proposal = signal("buy", 2, quote);
    const block = (budgetCents: number) => riskBlock(account(), proposal, { ...defaultLimits, budgetCents }, "AAPL");
    assert.match(block(min - 1), /whole share/);
    assert.equal(block(min), "");
  }
});

test("allows 1e-8 crypto units while rejecting zero or unsafe simulated quantities", () => {
  const proposal = signal("buy", 2, 100_000_000_000);
  assert.equal(riskBlock(account(), proposal, { ...defaultLimits, budgetCents: 2 }, "BTC"), "");
  assert.ok(riskBlock(account(), proposal, { ...defaultLimits, budgetCents: 1 }, "BTC"));
  assert.ok(riskBlock(account(), proposal, defaultLimits, "SPY"));
  assert.ok(riskBlock(account(), signal("buy", 2, 1), defaultLimits, "BTC"));
  assert.ok(riskBlock(account(), signal("buy", 2, Number.MAX_SAFE_INTEGER), defaultLimits, "BTC"));
});

test("reserves the entire buy budget but lets exits reduce an over-limit book", () => {
  const book = account("BTC", "SPY");
  const buy = signal("buy");
  const limits = { ...defaultLimits, maxPositions: 3, maxCostCents: 120_022 };
  book.cashCents = limits.budgetCents;
  assert.equal(riskBlock(book, buy, limits, "AAPL"), "");
  assert.match(riskBlock(book, buy, { ...limits, maxCostCents: 120_021 }, "AAPL"), /cost/);
  assert.match(riskBlock(book, buy, { ...limits, maxPositions: 2 }, "AAPL"), /Position/);
  assert.ok(riskBlock(book, buy, limits, "SPY"));
  book.cashCents--;
  assert.match(riskBlock(book, buy, limits, "AAPL"), /cash/);
  book.cashCents = 0;
  const over = { ...limits, maxPositions: 1, maxCostCents: 1 };
  assert.equal(riskBlock(book, signal("sell"), over, "SPY"), "");
  assert.equal(riskBlock(book, signal("sell"), over, "BTC"), "");
  assert.ok(riskBlock(book, signal("sell"), over, "AAPL"));
  assert.ok(riskBlock(book, signal("sell", 1), over, "SPY"));
});

test("malformed accounts, positions, signals and unknown instruments fail closed", () => {
  const buy = signal("buy");
  for (const bad of [
    { cashCents: NaN }, { feesCents: -1 }, { realizedCents: Infinity }, { positions: [null] },
    { positions: [position("AAPL"), position("AAPL")] }, { positions: [position("UNKNOWN")] },
    { positions: [{ ...position("SPY"), costCents: -1 }] }, { positions: [{ ...position("SPY"), quantity: 1.1 }] },
  ]) assert.ok(riskBlock({ ...account(), ...bad } as PaperAccount, buy, defaultLimits, "BTC"));
  for (const bad of [
    { status: "blocked" }, { action: "wait" }, { rows: [] }, { rows: [null, null, null] },
    { closeAt: NaN }, { expiresAt: buy.closeAt }, { priceMicros: 0 }, { priceMicros: Infinity },
  ]) assert.ok(riskBlock(account(), { ...buy, ...bad } as PaperSignal, defaultLimits, "BTC"));
  assert.ok(riskBlock(account(), buy, defaultLimits, "UNKNOWN"));
});

test("simulated amounts and aggregate fees, cash and realized P&L stay within safe integers", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const stock = account("AAPL");
  const sell = signal("sell"); // One share nets 9,990 cents after the 5-cent fee.
  const check = (overrides: Partial<PaperAccount>) => riskBlock({ ...stock, ...overrides }, sell, defaultLimits, "AAPL");
  assert.equal(check({ feesCents: max - 5, cashCents: max - 9_990, realizedCents: -max + 21 }), "");
  assert.ok(check({ feesCents: max - 4 }));
  assert.ok(check({ cashCents: max - 9_989 }));
  assert.ok(check({ realizedCents: -max + 20 }));
  assert.ok(riskBlock({ ...account(), feesCents: max }, signal("buy"), defaultLimits, "BTC"));
});

test("sorts exits before entries, then strongest vote and ASCII symbol, leaving waits last", () => {
  const candidates = [
    { symbol: "AAPL", signal: signal("wait") }, { symbol: "BTC", signal: signal("buy", 3) },
    { symbol: "MSFT", signal: signal("sell", 2) }, { symbol: "SPY", signal: signal("sell", 3) },
    { symbol: "AVAX", signal: signal("buy", 3) }, { symbol: "ETH", signal: signal("buy", 2) },
  ];
  assert.equal(comparePriority(candidates[0], candidates[0]), 0);
  assert.deepEqual(candidates.sort(comparePriority).map(c => c.symbol), ["SPY", "MSFT", "AVAX", "BTC", "ETH", "AAPL"]);
});
