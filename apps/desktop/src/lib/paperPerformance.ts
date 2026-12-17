import { instruments, intervals } from "./markets.ts";
import { paperNames, type PaperAccount, type PaperReceipt } from "./paper.ts";

/** All rows in append order, oldest first. The Rust ledger verifies the journal.
 * A compact row has no market quote or account balance. */
export type PerformanceRow = Pick<PaperReceipt,
  "id" | "symbol" | "at" | "side" | "status" | "source" | "rule" | "interval" |
  "realizedCents" | "amountCents" | "feeCents" | "priceMicros" | "alternativeMicros"
> & { model?: string };

/** Attribute a completed trade to entry.source, entry.rule and entry.model. */
export interface RoundTrip {
  entry: PerformanceRow;
  exit: PerformanceRow;
  costCents: number;
  feesCents: number;
  netCents: number;
  returnPct: number;
  mixedExit: boolean;
}
export interface Opportunity {
  decline: PerformanceRow;
  fill: PerformanceRow | null;
  status: "matched" | "unresolved" | "legacy";
  /** Pre-fee, per-unit difference relative to the declined simulated price.
   * Positive means the declined price was better. This is not realized P&L. */
  advantagePct: number | null;
}
export interface PerformancePoint {
  at: number;
  netCents: number;
  drawdownCents: number;
}
export interface PerformanceSummary {
  netCents: number;
  closed: number;
  wins: number;
  winRatePct: number | null;
  maxDrawdownCents: number;
  meanReturnPct: number | null;
  /** Mean net return / sample standard deviation per trade. No annualization. */
  meanOverSd: number | null;
  series: PerformancePoint[];
}

const hash = /^[0-9a-f]{64}$/;
const symbols = new Set<string>(instruments.map(i => i.symbol));
const initialCents = 10_000_000; // paper_desk::INITIAL_CASH

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Paper ledger rows do not reconcile.");
}

function cents(n: number): number {
  check(Number.isSafeInteger(n));
  return n;
}

function validate(rows: readonly PerformanceRow[]) {
  check(Array.isArray(rows));
  const ids = new Set<string>();
  for (const r of rows) {
    check(r && typeof r.id === "string" && hash.test(r.id) && !ids.has(r.id));
    ids.add(r.id);
    check(symbols.has(r.symbol) && intervals.includes(r.interval) &&
      Number.isSafeInteger(r.at) && r.at > 0 && r.at <= 8_640_000_000_000_000 &&
      (r.side === "buy" || r.side === "sell") && (r.source === "logic" || r.source === "openai") &&
      typeof r.rule === "string" && Object.hasOwn(paperNames, r.rule));
    if (r.model !== undefined) {
      check(r.source === "openai" && typeof r.model === "string" && /^[\w.:-]{1,100}$/.test(r.model));
    }
    if (r.alternativeMicros !== undefined) {
      check(r.status === "declined" && Number.isSafeInteger(r.alternativeMicros) && r.alternativeMicros > 0);
    }
    if (r.status === "filled") {
      check(Number.isSafeInteger(r.priceMicros) && r.priceMicros > 0 && cents(r.amountCents) > 0 &&
        cents(r.feeCents) >= 0 && r.feeCents <= r.amountCents && Number.isSafeInteger(r.realizedCents) &&
        (r.side === "sell" || r.realizedCents === 0));
    } else {
      check((r.status === "declined" || r.status === "rejected") && r.priceMicros === 0 &&
        r.amountCents === 0 && r.feeCents === 0 && r.realizedCents === 0);
    }
  }
}

// Each symbol supports one entry and one full exit. Pair before filtering,
// keeping append order even if the wall clock moved backward.
function replay(rows: readonly PerformanceRow[]) {
  validate(rows);
  const open = new Map<string, PerformanceRow>();
  const trades: RoundTrip[] = [];
  let cash = initialCents, realized = 0, fees = 0;
  for (const row of rows) {
    if (row.status !== "filled") continue;
    fees = cents(fees + row.feeCents);
    const entry = open.get(row.symbol);
    if (row.side === "buy") {
      const cost = cents(row.amountCents + row.feeCents);
      check(!entry && cost <= cash);
      cash -= cost;
      open.set(row.symbol, row);
    } else {
      check(entry);
      open.delete(row.symbol);
      const costCents = cents(entry.amountCents + entry.feeCents);
      const proceeds = row.amountCents - row.feeCents;
      const netCents = proceeds - costCents;
      check(netCents === row.realizedCents);
      cash = cents(cash + proceeds);
      realized = cents(realized + netCents);
      trades.push({
        entry, exit: row, costCents, netCents, feesCents: entry.feeCents + row.feeCents,
        returnPct: 100 * (netCents / costCents),
        mixedExit: entry.source !== row.source || entry.rule !== row.rule || entry.model !== row.model,
      });
    }
  }
  return { trades, open, cash, realized, fees };
}

export function pairTrades(rows: readonly PerformanceRow[]): RoundTrip[] {
  return replay(rows).trades;
}

/** Check the compact projection against the account. Only Rust has enough
 * information to verify exact quantities and the cryptographic chain. */
export function reconcilePerformance(rows: readonly PerformanceRow[], account: PaperAccount): boolean {
  try {
    const { open, cash, realized, fees } = replay(rows);
    check(typeof account.root === "string" && hash.test(account.root) && account.count === rows.length &&
      account.cashCents === cash && account.realizedCents === realized && account.feesCents === fees &&
      Array.isArray(account.positions) && account.positions.length === open.size &&
      Array.isArray(account.history) && account.history.length === Math.min(50, rows.length));
    for (const p of account.positions) {
      const entry = open.get(p.symbol);
      check(entry && Number.isSafeInteger(p.quantity) && p.quantity > 0 &&
        entry.amountCents + entry.feeCents === p.costCents && p.priceMicros === entry.priceMicros);
      // Match the ledger's entry rounding. Different fractional quantities
      // can round up to the same cent, but a different gross amount is invalid.
      const crypto = instruments.some(item => item.symbol === p.symbol && item.market === "crypto");
      const divisor = 10_000n * (crypto ? 100_000_000n : 1n);
      const gross = (BigInt(p.quantity) * BigInt(p.priceMicros) + divisor - 1n) / divisor;
      check(gross === BigInt(entry.amountCents));
      open.delete(p.symbol);
    }
    for (let i = 0; i < account.history.length; i++) {
      const full = account.history[i];
      const row = rows[rows.length - i - 1];
      check(full.id === row.id && full.symbol === row.symbol && full.side === row.side &&
        full.status === row.status && full.at === row.at && full.source === row.source &&
        full.rule === row.rule && full.interval === row.interval && full.decision?.model === row.model &&
        full.priceMicros === row.priceMicros && full.amountCents === row.amountCents &&
        full.feeCents === row.feeCents && full.realizedCents === row.realizedCents &&
        full.alternativeMicros === row.alternativeMicros);
    }
    return true;
  } catch {
    return false;
  }
}

/** Compare before filtering. Several declines can share one later fill.
 * Never skip an equal-time or earlier-time match to find a preferable price. */
export function compareDeclines(rows: readonly PerformanceRow[]): Opportunity[] {
  validate(rows);
  const next = new Map<string, PerformanceRow>();
  const comparisons: Opportunity[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const decline = rows[i];
    const key = decline.symbol + "/" + decline.side;
    if (decline.status === "filled") {
      next.set(key, decline);
    } else if (decline.status === "declined") {
      const basis = decline.alternativeMicros;
      const fill = next.get(key);
      if (basis === undefined || !fill || fill.at <= decline.at) {
        comparisons.push({ decline, fill: null, status: basis === undefined ? "legacy" : "unresolved", advantagePct: null });
      } else {
        const difference = decline.side === "buy" ? fill.priceMicros - basis : basis - fill.priceMicros;
        comparisons.push({ decline, fill, status: "matched", advantagePct: 100 * (difference / basis) });
      }
    }
  }
  return comparisons.reverse();
}

/** Close order is the realized equity path, starting at zero. Arithmetic
 * returns are equally weighted, with both fees included in each outcome. */
export function summarize(trades: readonly RoundTrip[]): PerformanceSummary {
  const series: PerformancePoint[] = [];
  let netCents = 0, peak = 0, maxDrawdownCents = 0, wins = 0, mean = 0, m2 = 0;
  for (const trade of trades) {
    check(Number.isFinite(trade.returnPct) && Number.isSafeInteger(trade.exit.at) &&
      Number.isSafeInteger(trade.netCents) && cents(trade.costCents) > 0);
    netCents = cents(netCents + trade.netCents);
    if (trade.netCents > 0) wins++;
    peak = Math.max(peak, netCents);
    const drawdownCents = cents(peak - netCents);
    maxDrawdownCents = Math.max(maxDrawdownCents, drawdownCents);
    series.push({ at: trade.exit.at, netCents, drawdownCents });
    const delta = trade.returnPct - mean;
    mean += delta / series.length;
    m2 += delta * (trade.returnPct - mean);
  }
  const closed = series.length;
  const sd = closed >= 5 && m2 > 0 ? Math.sqrt(m2 / (closed - 1)) : 0;
  return {
    netCents, closed, wins, maxDrawdownCents, series,
    winRatePct: closed ? 100 * (wins / closed) : null,
    meanReturnPct: closed ? mean : null,
    meanOverSd: sd > 0 && Number.isFinite(mean / sd) ? mean / sd : null,
  };
}
