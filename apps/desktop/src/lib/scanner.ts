import { instruments } from "./markets.ts";
import type { PaperAccount } from "./paper.ts";
import type { PaperSignal } from "./paperSignal.ts";

export type ScanLimits = {
  budgetCents: number;
  maxCostCents: number;
  maxPositions: number;
  minVotes: number;
};

export const defaultLimits: ScanLimits = {
  budgetCents: 100_000, maxCostCents: 2_500_000, maxPositions: 5, minVotes: 2,
};

const bounds = { budgetCents: 1_000_000, maxCostCents: 10_000_000, maxPositions: 11, minVotes: 3 };
const keys = Object.keys(bounds) as (keyof ScanLimits)[];
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const safe = BigInt(Number.MAX_SAFE_INTEGER);

// Read only the four own data properties. Never invoke a getter or carry
// arbitrary policy fields into a review ticket.
function readLimits(input: ScanLimits): ScanLimits | null {
  try {
    if (!input || Object.getPrototypeOf(input) !== Object.prototype ||
        Reflect.ownKeys(input).length !== keys.length) return null;
    const out = {} as ScanLimits;
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(input, key);
      if (!field?.enumerable || !positive(field.value) || field.value > bounds[key]) return null;
      out[key] = field.value;
    }
    return out;
  } catch {
    return null;
  }
}

export function validLimits(l: ScanLimits): boolean {
  return readLimits(l) !== null;
}

export function agreement(signal: PaperSignal): number {
  if (signal?.status !== "ready" || (signal.action !== "buy" && signal.action !== "sell") ||
      !Array.isArray(signal.rows) || signal.rows.length !== 3) return 0;
  const remaining = new Set(["trend", "breakout", "reversion"]);
  const desired = signal.action === "buy" ? "long" : "flat";
  let votes = 0;
  for (const row of signal.rows) {
    if (!row || !remaining.delete(row.id) || (row.state !== "long" && row.state !== "flat")) return 0;
    if (row.state === desired) votes++;
  }
  return votes;
}

type Candidate = { symbol: string; signal: PaperSignal };

export function comparePriority(a: Candidate, b: Candidate): number {
  const av = agreement(a.signal), bv = agreement(b.signal);
  const rank = (item: Candidate, votes: number) => !votes ? 2 : item.signal.action === "sell" ? 0 : 1;
  return rank(a, av) - rank(b, bv) || bv - av || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);
}

/** The caller checks freshness with evaluatePaper before each preview and
 * approval. This deterministic filter has no wall clock or authority to fill. */
export function riskBlock(account: PaperAccount, signal: PaperSignal, limits: ScanLimits, symbol: string): string {
  const policy = readLimits(limits);
  if (!policy) return "Check the scanner limits.";
  // Keep legacy limits readable, never silently weaken the requested minimum.
  // A high breakout rules out oversold. A low breakdown and a close at/above
  // SMA20 force SMA5 above SMA20, so those two exits preclude a trend exit.
  if (policy.minVotes === 3) return "Three votes cannot agree on an entry or exit. Choose one or two.";
  const asset = instruments.find(item => item.symbol === symbol);
  if (!asset) return "Unknown paper instrument.";
  if (signal?.status !== "ready" || (signal.action !== "buy" && signal.action !== "sell")) {
    return "No position change to review.";
  }
  if (!positive(signal.priceMicros) || !positive(signal.closeAt) ||
      !positive(signal.expiresAt) || signal.expiresAt <= signal.closeAt) return "Invalid paper signal.";
  const votes = agreement(signal);
  if (votes < policy.minVotes) return `Need ${policy.minVotes} agreeing votes. Found ${votes}.`;
  const unavailable = "Check the paper account.";
  if (!account || !Number.isSafeInteger(account.cashCents) || account.cashCents < 0 ||
      !Number.isSafeInteger(account.feesCents) || account.feesCents < 0 ||
      !Number.isSafeInteger(account.realizedCents) || !Array.isArray(account.positions) ||
      account.positions.length > instruments.length) return unavailable;
  const held = new Set<string>();
  let cost = 0n;
  for (const position of account.positions) {
    if (!position || held.has(position.symbol) || !instruments.some(i => i.symbol === position.symbol) ||
        !positive(position.costCents) || !positive(position.priceMicros) || !positive(position.quantity)) return unavailable;
    held.add(position.symbol);
    cost += BigInt(position.costCents);
  }
  const price = BigInt(signal.priceMicros);
  const units = asset.market === "stocks" ? 1n : 100_000_000n;
  const divisor = 10_000n * units;
  // Mirror the ledger's safe-integer checks for both the fill and aggregates.
  const checkTotals = (amount: bigint, basis?: number) => {
    const fee = (amount * 5n + 9_999n) / 10_000n;
    const pnl = basis === undefined ? 0n : amount - fee - BigInt(basis);
    const realized = BigInt(account.realizedCents) + pnl;
    if (amount > safe || BigInt(account.feesCents) + fee > safe ||
        BigInt(account.cashCents) + amount - fee > safe || realized < -safe || realized > safe) {
      return "Amount exceeds the paper ledger's numeric limits.";
    }
    return "";
  };
  if (signal.action === "sell") {
    const heldPosition = account.positions.find(position => position.symbol === symbol);
    if (!heldPosition) return "No open paper position to exit.";
    const proceeds = BigInt(heldPosition.quantity) * (price * 9_995n / 10_000n) / divisor;
    if (proceeds < 1n) return "Simulated proceeds are below one cent.";
    return checkTotals(proceeds, heldPosition.costCents);
  }
  if (held.has(symbol)) return "A paper position is already open.";
  if (held.size >= policy.maxPositions) return "Position limit reached.";
  if (account.cashCents < policy.budgetCents) return "Insufficient paper cash for this budget.";
  if (cost + BigInt(policy.budgetCents) > BigInt(policy.maxCostCents)) return "Open cost limit exceeded.";
  // Mirror paper_desk::Account::fill. Apply adverse slippage in micros first,
  // then reserve the fee in cents before rounding quantity down to whole units.
  const fill = (price * 10_005n + 9_999n) / 10_000n;
  const available = BigInt(policy.budgetCents) * 10_000n / 10_005n;
  const quantity = available * divisor / fill;
  if (fill > safe || quantity > safe) return "Entry exceeds the paper price or quantity range.";
  if (quantity === 0n) return asset.market === "stocks"
    ? "Budget cannot cover one whole share with fees and slippage."
    : "Budget cannot cover one fractional unit with fees and slippage.";
  return checkTotals((quantity * fill + divisor - 1n) / divisor);
}
