import type { PaperAccount } from "./paper.ts";

export type PaperRiskLimits = {
  maxEntryCents: number;
  maxCostCents: number;
  maxPositions: number;
  dailyLossCents: number;
  maxDrawdownCents: number;
  halted: boolean;
};

export type PaperRisk = {
  limits: PaperRiskLimits;
  /** UTC midnight of the day used to accumulate realized P&L. */
  asOf: number;
  todayCents: number;
  peakCents: number;
  drawdownCents: number;
  openCostCents: number;
  updatedAt: number | null;
  changes: number;
  blocked: string;
};

const bounded = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
const keys = ["maxEntryCents", "maxCostCents", "maxPositions", "dailyLossCents", "maxDrawdownCents", "halted"];

export function validRiskLimits(l: PaperRiskLimits): boolean {
  return !!l && Object.getPrototypeOf(l) === Object.prototype && Reflect.ownKeys(l).length === keys.length &&
    keys.every(key => {
      const field = Object.getOwnPropertyDescriptor(l, key);
      return field?.enumerable && Object.hasOwn(field, "value");
    }) && bounded(l.maxEntryCents, 1, 1_000_000) &&
    bounded(l.maxCostCents, 1, 11_000_000) && bounded(l.maxPositions, 1, 11) &&
    bounded(l.dailyLossCents, 0, 10_000_000) && bounded(l.maxDrawdownCents, 0, 10_000_000) &&
    typeof l.halted === "boolean";
}

export function encodeRisk(l: PaperRiskLimits): string {
  if (!validRiskLimits(l)) throw new Error("invalid");
  return [l.maxEntryCents, l.maxCostCents, l.maxPositions, l.dailyLossCents, l.maxDrawdownCents, +l.halted].join(",");
}

export function parseRisk(header: unknown): PaperRiskLimits | null {
  if (typeof header !== "string" || !/^\d{1,7},\d{1,8},\d{1,2},\d{1,8},\d{1,8},[01]$/.test(header)) return null;
  const [maxEntryCents, maxCostCents, maxPositions, dailyLossCents, maxDrawdownCents, pause] = header.split(",").map(Number);
  const limits = { maxEntryCents, maxCostCents, maxPositions, dailyLossCents, maxDrawdownCents, halted: !!pause };
  return validRiskLimits(limits) && encodeRisk(limits) === header ? limits : null;
}

/** The engine repeats these checks against its verified account at approval. */
export function entryRiskBlock(risk: PaperRisk, budgetCents: number, positions: number): string {
  if (!risk || !validRiskLimits(risk.limits) || !bounded(budgetCents, 1, 1_000_000) || !bounded(positions, 0, 11) ||
      !bounded(risk.openCostCents, 0, 11_000_000) || !Number.isSafeInteger(risk.todayCents) ||
      !bounded(risk.drawdownCents, 0, Number.MAX_SAFE_INTEGER) || typeof risk.blocked !== "string") {
    return "Verify the paper account limits.";
  }
  const l = risk.limits;
  if (l.halted) return "New paper entries are paused.";
  if (l.dailyLossCents && risk.todayCents <= -l.dailyLossCents) return "Daily realized loss limit reached.";
  if (l.maxDrawdownCents && risk.drawdownCents >= l.maxDrawdownCents) return "Realized drawdown limit reached.";
  if (positions >= l.maxPositions) return "Account position limit reached.";
  if (budgetCents > l.maxEntryCents) return "Budget exceeds the account entry limit.";
  if (risk.openCostCents + budgetCents > l.maxCostCents) return "Budget exceeds the account open cost limit.";
  return risk.blocked;
}

export function validRiskAccount(a: PaperAccount): a is PaperAccount & {risk: PaperRisk} {
  const r = a?.risk;
  return !!r && typeof a.root === "string" && /^[a-f0-9]{64}$/.test(a.root) &&
    bounded(a.cashCents, 0, Number.MAX_SAFE_INTEGER) && bounded(a.count, 0, 100_000) &&
    validRiskLimits(r.limits) && bounded(r.asOf, 0, 8_640_000_000_000_000) &&
    r.asOf % 86_400_000 === 0 && bounded(r.changes, 0, 100_000) &&
    a.count + r.changes <= 100_000 &&
    (r.changes === 0 ? r.updatedAt === null : r.updatedAt !== null && bounded(r.updatedAt, 1, 8_640_000_000_000_000)) &&
    Number.isSafeInteger(r.todayCents) && Number.isSafeInteger(a.realizedCents) &&
    bounded(r.peakCents, 0, Number.MAX_SAFE_INTEGER) && bounded(r.drawdownCents, 0, Number.MAX_SAFE_INTEGER) &&
    r.peakCents - a.realizedCents === r.drawdownCents && Array.isArray(a.positions) && a.positions.length <= 11 &&
    a.positions.every(p => p && bounded(p.costCents, 1, 1_000_000)) &&
    r.openCostCents === a.positions.reduce((sum, p) => sum + p.costCents, 0) &&
    r.blocked === entryRiskBlock({ ...r, blocked: "" }, 1, a.positions.length);
}

/** Both receipts and policy changes advance the ledger. A new UTC day can
 * change the risk projection without appending anything. */
export function riskRefresh(current: (PaperAccount & {risk:PaperRisk}) | null,
    incoming: PaperAccount, dirty: boolean): "apply" | "preserve" | "review" | "ignore" | "invalid" {
  if (!validRiskAccount(incoming)) return "invalid";
  if (!current) return "apply";
  const before = current.count + current.risk.changes;
  const next = incoming.count + incoming.risk.changes;
  if (next < before) return "ignore";
  if (next === before) {
    if (current.root !== incoming.root || current.count !== incoming.count ||
        encodeRisk(current.risk.limits) !== encodeRisk(incoming.risk.limits)) return "invalid";
    if (incoming.risk.asOf <= current.risk.asOf) return "ignore";
    return dirty ? "preserve" : "apply";
  }
  if (current.root === incoming.root || current.count > incoming.count ||
      current.risk.changes > incoming.risk.changes) return "invalid";
  return dirty ? "review" : "apply";
}
