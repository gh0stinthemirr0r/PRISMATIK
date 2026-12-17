import { maxAge, sources, type Snapshot } from "./markets.ts";
import { monitorRules, type RulePosition, type RuleReading } from "./strategy.ts";

const methods = ["trend", "breakout", "reversion"] as const;
export type PaperRule = typeof methods[number] | "consensus";

export interface PaperSignal {
  status: "ready" | "blocked";
  action: "buy" | "sell" | "wait";
  reason: string;
  rows: RuleReading[];
  /** UTC milliseconds. A signal is invalid at or after expiresAt. */
  closeAt: number;
  expiresAt: number;
  /** Selected last price in millionths of USD, before hypothetical fees and slippage. */
  priceMicros: number;
}

function blocked(reason: string): PaperSignal {
  return { status: "blocked", action: "wait", reason, rows: [], closeAt: 0, expiresAt: 0, priceMicros: 0 };
}

/** Pure simulation input. The caller supplies server time and the paper ledger's
 * state. Nothing is persisted, submitted or executed by this function. */
export function evaluatePaper(data: Snapshot, now: number, position: RulePosition, rule: PaperRule): PaperSignal {
  if (rule !== "consensus" && !methods.includes(rule)) return blocked("Choose a supported paper rule.");
  if (position !== "flat" && position !== "long") return blocked("Paper position unavailable.");

  // monitorRules revalidates readSnapshot, both observations, provider-specific
  // bar completeness and the trailing 21 uninterrupted bars at the supplied time.
  const report = monitorRules(data, now, position);
  if (report.status !== "ready" || report.closeAt === null) return blocked(report.reason);
  const { closeAt } = report;
  const quote = data.quotes.find(q => q.symbol === data.asset);
  if (!quote) return blocked("No quote for the selected instrument.");

  // A recently retrieved IEX snapshot can contain an older trade, including
  // during a holiday or halt. Kraken gives us only the ticker observation time.
  const iex = data.provider === sources.stocks;
  const tickerAt = data.evidence[0].observedAt;
  const quoteAt = iex ? quote.eventTime : tickerAt;
  if (quoteAt === undefined || quoteAt > tickerAt || now - quoteAt >= maxAge) {
    return blocked(iex ? "No IEX trade for this symbol in the last 45 seconds." : "Kraken observation expired.");
  }
  if (quoteAt < closeAt) {
    return blocked(iex ? "Waiting for an IEX trade after the bar closed." : "Waiting for a Kraken observation after the bar closed.");
  }
  const expiresAt = Math.min(quoteAt + maxAge, tickerAt + maxAge, closeAt + data.interval * 60_000);
  if (!Number.isSafeInteger(expiresAt) || now >= expiresAt) return blocked("Paper quote expired.");
  const priceMicros = Math.round(quote.price * 1_000_000);
  if (!Number.isSafeInteger(priceMicros) || priceMicros <= 0) return blocked("Quote is outside the paper price range.");

  const rows = report.rows.filter(row => row.id !== "hold");
  if (rows.length !== methods.length || !methods.every(id => rows.some(row => row.id === id))) {
    return blocked("Incomplete rule comparison.");
  }
  const votes = rows.filter(row => row.state === "long").length;
  const single = rows.find(row => row.id === rule);
  const target = single ? single.state : votes >= 2 ? "long" : "flat";
  const action = target === position ? "wait" : target === "long" ? "buy" : "sell";
  const ruleText = single ? single.name + " targets " + target + "." :
    votes + " of 3 rules target long. Consensus requires at least 2.";
  const source = iex ? "Uses the last IEX trade." : "Kraken reports observation time only.";
  const reason = ruleText + " Paper position " + position + " → " + target + ". " + source;
  return { status: "ready", action, reason, rows, closeAt, expiresAt, priceMicros };
}
