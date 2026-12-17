import { instruments, maxAge, readSnapshot, type Bar, type Market, type Snapshot } from "./markets.ts";
import { coreSession, scheduledStockBreak } from "./stockSessions.ts";

// Descriptive, single-asset comparison of fixed rules. No fitting, parameter
// search, order routing, clock access, persistence or research-run artifacts.
const rules = [
  { id: "hold", name: "Buy & hold", rule: "Hold throughout each eligible stretch." },
  { id: "trend", name: "SMA trend", rule: "Long while the 5-bar SMA exceeds the 20-bar SMA." },
  { id: "breakout", name: "Breakout", rule: "Enter above the prior 20 highs. Exit below the prior 10 lows." },
  { id: "reversion", name: "Mean reversion", rule: "Enter 1.5σ below the 20-bar mean. Exit at the mean." },
] as const;

export interface StrategyResult {
  id: typeof rules[number]["id"];
  name: string;
  rule: string;
  /** Percentage points, with drawdown expressed as a positive magnitude. */
  net: number;
  gross: number;
  drawdown: number;
  exposure: number;
  /** Completed round trips and individual charged sides, respectively. */
  trades: number;
  turnover: number;
  /** Initial zero followed by cumulative net percentage at each test close. */
  series: number[];
}

export interface StrategyReport {
  status: "ready" | "insufficient" | "invalid";
  reason: string;
  rows: StrategyResult[];
  trainBars: number;
  testBars: number;
  eligibleBars: number;
  gaps: number;
  /** Zero-based indices of test bars which reset the simulation. */
  gapIndices: number[];
  costBps: number;
  /** Open timestamps in Unix seconds of the first and last test bars. */
  start: number;
  end: number;
}

const lookback = 21; // Signal close plus 20 earlier bars for the breakout channel.

/** Unix-second bar starts, interval in minutes. Never infer the market from
 * gaps. Only an explicit equity series may cross a scheduled closure. */
export function contiguousBars(previous: number, current: number, interval: number, market: Market = "crypto"): boolean {
  if (!Number.isSafeInteger(previous) || !Number.isSafeInteger(current) ||
      !Number.isSafeInteger(interval) || interval <= 0 || current <= previous) return false;
  return current - previous === interval * 60 ||
    (market === "stocks" && scheduledStockBreak(previous, current, interval));
}

const mean = (a: number[]) => a.reduce((sum, n) => sum + n, 0) / a.length;
// Means and population variance involve up to 20 normalized terms. Treat
// roundoff near a mathematical tie as equality. Raw OHLC comparisons are exact.
const tie = 32 * Number.EPSILON;

/** Only prior bars are supplied. No field of the execution bar enters a signal. */
function signals(window: Bar[]) {
  const prior = window.slice(0, -1);
  const close = window[lookback - 1].close;
  // Center on the latest close and normalize before taking moments. SMA
  // comparisons and z-scores are unchanged, even for very large price scales.
  const closes = window.slice(1).map(b => b.close);
  const scale = Math.max(...closes);
  const offsets = closes.map(value => (value - close) / scale);
  const fast = mean(offsets.slice(-5));
  const slow = mean(offsets);
  const sigma = Math.sqrt(mean(offsets.map(x => (x - slow) ** 2)));
  const high = Math.max(...prior.map(b => b.high));
  const low = Math.min(...prior.slice(-10).map(b => b.low));
  return {
    close, high, low,
    sma5: close + fast * scale,
    sma20: close + slow * scale,
    lowerBand: close + (slow - 1.5 * sigma) * scale,
    trend: fast - slow > tie,
    breakout: close > high,
    breakdown: close < low,
    oversold: slow - 1.5 * sigma > tie,
    belowMean: slow > tie,
  };
}

type Signal = ReturnType<typeof signals>;

function target(id: StrategyResult["id"], signal: Signal, long: boolean) {
  switch (id) {
    case "hold": return true;
    case "trend": return signal.trend;
    case "breakout": return long ? !signal.breakdown : signal.breakout;
    case "reversion": return long ? signal.belowMean : signal.oversold;
  }
}

export type RulePosition = "flat" | "long";
export interface RuleReading {
  id: StrategyResult["id"];
  name: string;
  /** Hypothetical rule state if evaluated with the supplied starting state. */
  state: RulePosition;
  /** Predicate for the long state. The benchmark is unconditional. */
  metric: string;
  value: number;
  comparison: ">" | "<" | ">=" | "always";
  reference: string;
  threshold: number | null;
}

export interface RuleReport {
  status: "ready" | "stale" | "insufficient" | "invalid";
  reason: string;
  position: RulePosition;
  /** UTC milliseconds. The interval end and actual observation are distinct. */
  openAt: number | null;
  closeAt: number | null;
  observedAt: number | null;
  rows: RuleReading[];
}

/** Read a single completed window. Never promote a partial bar using wall time.
 * This is independent of the comparison's test split and forced final exit. */
export function monitorRules(data: Snapshot, now: number, position: RulePosition = "flat"): RuleReport {
  const unavailable = (status: Exclude<RuleReport["status"], "ready">, reason: string): RuleReport =>
    ({ status, reason, position, rows: [], openAt: null, closeAt: null, observedAt: null });
  const asset = instruments.find(item => item.symbol === data?.asset);
  if (!asset || !Number.isSafeInteger(now) || now <= 0 || (position !== "long" && position !== "flat")) {
    return unavailable("invalid", "Check the instrument, scenario and clock.");
  }
  if (Array.isArray(data.evidence) && data.evidence.some(e => e && (e.observedAt > now || now - e.observedAt >= maxAge))) {
    return unavailable("stale", "Waiting for a fresh observation.");
  }
  if (!readSnapshot(data, asset, data.interval, now)) {
    return unavailable("invalid", "The source records or bar history could not be verified.");
  }
  const step = data.interval * 60;
  const observedAt = data.evidence[1].observedAt;
  const tailEnd = (data.bars[data.bars.length - 1].time + step) * 1000;
  // Kraken includes a provisional tail. IEX may omit the current bucket.
  // Both bridges finish the ticker request before requesting bars. A final
  // IEX bucket that elapsed during the second request needs a new observation.
  const includeTail = asset.market === "stocks" && tailEnd <= observedAt;
  if (includeTail && tailEnd > data.evidence[0].observedAt) {
    return unavailable("stale", "A bar closed during retrieval. Waiting for the next snapshot.");
  }
  const end = data.bars.length - (includeTail ? 0 : 1);
  if (end < lookback) return unavailable("insufficient", "Need 21 consecutive completed bars.");
  const window = data.bars.slice(end - lookback, end);
  const openAt = window[lookback - 1].time * 1000;
  const closeAt = openAt + step * 1000;
  if (closeAt > observedAt || now - closeAt >= step * 1000) {
    if (asset.market === "stocks") {
      const session = coreSession(now);
      if (session === "closed") return unavailable("stale", "Outside scheduled US regular hours. No fresh completed IEX bar.");
      if (session === "open") return unavailable("stale", "US regular hours. Waiting for the latest completed IEX bar.");
    }
    return unavailable("stale", "The latest completed bar is missing.");
  }
  if (window.some((bar, i) => i > 0 && !contiguousBars(window[i - 1].time, bar.time, data.interval, asset.market))) {
    return unavailable("insufficient", "Need 21 consecutive completed bars after an unexplained gap.");
  }

  const signal = signals(window);
  const long = position === "long";
  // With a strict breakdown the four preceding closes exceed this close.
  // If the close is at or above the 20-bar mean then the fast mean must
  // exceed it too. Near a numeric tie, never issue a contradictory ballot.
  if (long && signal.breakdown && !signal.belowMean && !signal.trend) {
    return unavailable("invalid", "The exit thresholds are too close to distinguish at this price precision.");
  }
  const rows = rules.map(({id, name}): RuleReading => {
    const state: RulePosition = target(id, signal, long) ? "long" : "flat";
    const base = { id, name, state, metric: "Close", value: signal.close };
    switch (id) {
      case "hold":
        return { ...base, comparison: "always", reference: "Eligible window", threshold: null };
      case "trend":
        return { ...base, metric: "SMA 5", value: signal.sma5, comparison: ">", reference: "SMA 20", threshold: signal.sma20 };
      case "breakout":
        return long
          ? { ...base, comparison: ">=", reference: "Prior 10 low", threshold: signal.low }
          : { ...base, comparison: ">", reference: "Prior 20 high", threshold: signal.high };
      case "reversion":
        return { ...base, comparison: "<", reference: long ? "SMA 20" : "SMA 20 − 1.5σ",
          threshold: long ? signal.sma20 : signal.lowerBand };
    }
  });
  if (rows.some(row => !Number.isFinite(row.value) || (row.threshold !== null && !Number.isFinite(row.threshold)))) {
    return unavailable("invalid", "The price range exceeds numeric limits.");
  }
  return { status: "ready", reason: "", position, openAt, closeAt, observedAt, rows };
}

function evaluate(rule: typeof rules[number], test: Bar[], inputs: (Signal | null)[], costBps: number) {
  const sideFactor = 1 - costBps / 10_000;
  const series = [0];
  let gross = 1, net = 1, peak = 1, drawdown = 0;
  let long = false, exposed = 0, turnover = 0;
  function changePosition(next: boolean) {
    if (next !== long) {
      net *= sideFactor;
      turnover++;
      long = next;
    }
  }
  for (let i = 0; i < test.length; i++) {
    const signal = inputs[i];
    const bar = test[i];
    // Carry through scheduled closures to this open before switching sides.
    // At an unexplained gap, discard the move and charge a reset at the last mark.
    // This is an accounting convention, not a claim of a fill before the gap.
    if (signal && long) {
      const carry = bar.open / test[i - 1].close;
      net *= carry;
      gross *= carry;
    }
    changePosition(signal ? target(rule.id, signal, long) : false);
    if (long) {
      const move = bar.close / bar.open;
      net *= move;
      gross *= move;
      exposed++;
    }
    if (i === test.length - 1) changePosition(false);
    if (!(gross > 0 && net > 0 && Number.isFinite(gross * 100) && Number.isFinite(net * 100))) {
      return null;
    }
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, 100 * (1 - net / peak));
    series.push(100 * (net - 1));
  }
  return {
    ...rule, net: series[series.length - 1], gross: 100 * (gross - 1), series,
    drawdown, exposure: 100 * exposed / test.length, trades: turnover / 2, turnover,
  };
}

/**
 * Walk forward one open at a time on the second half of completed bars.
 * The first half supplies history only. All rules start flat, share the
 * same warm-up after gaps and close out at the end. Costs apply per side.
 */
export function compareStrategies(bars: readonly Bar[], interval: number, costBps = 5, market: Market = "crypto"): StrategyReport {
  const report: StrategyReport = {
    status: "invalid", reason: "", rows: [], trainBars: 0, testBars: 0, eligibleBars: 0,
    gaps: 0, gapIndices: [], costBps, start: 0, end: 0,
  };
  if (!Number.isFinite(costBps) || costBps < 0 || costBps > 100) {
    return { ...report, costBps: 0, reason: "Choose a cost between 0 and 100 bps per side." };
  }
  if (!Array.isArray(bars) || !Number.isSafeInteger(interval) || interval <= 0) {
    return { ...report, reason: "Check the bar history and interval." };
  }
  // Neither the price nor the timestamp of the provisional bar may influence a result.
  const completed: Bar[] = bars.slice(0, -1);
  if (completed.length < 64) {
    const reason = market === "stocks" && interval === 60
      ? "The seven-day IEX window has only " + completed.length + " completed hourly bars after excluding the latest. This test needs 64. Try 15 minutes."
      : "Need 64 completed bars plus the latest bar.";
    return { ...report, status: "insufficient", reason };
  }
  const step = interval * 60;
  const split = Math.floor(completed.length / 2);
  const test = completed.slice(split);
  const inputs: (Signal | null)[] = [];
  let contiguous = 0;
  for (let i = 0; i < completed.length; i++) {
    const bar = completed[i];
    if (!bar || !Number.isSafeInteger(bar.time) || bar.time < 0 ||
        ![bar.low, bar.high, bar.open, bar.close, bar.volume].every(Number.isFinite) ||
        bar.low <= 0 || bar.volume < 0 || bar.low > Math.min(bar.open, bar.close) ||
        bar.high < Math.max(bar.open, bar.close)) {
      return { ...report, reason: "A completed bar contains invalid market data." };
    }
    if (i > 0) {
      const gap = bar.time - completed[i - 1].time;
      if (gap < step) return { ...report, reason: "Bars overlap or appear out of order." };
      if (!contiguousBars(completed[i - 1].time, bar.time, interval, market)) {
        contiguous = 0;
        if (i >= split) {
          report.gapIndices.push(i - split);
          report.gaps++;
        }
      }
    }
    if (i >= split) {
      const ready = contiguous >= lookback;
      inputs.push(ready ? signals(completed.slice(i - lookback, i)) : null);
      if (ready) report.eligibleBars++;
    }
    contiguous++;
  }
  report.trainBars = split;
  report.testBars = test.length;
  report.start = test[0].time;
  report.end = test[test.length - 1].time;
  if (report.eligibleBars < 10) {
    return { ...report, status: "insufficient",
      reason: "Need 10 test bars with 21 consecutive prior bars each. Try a shorter interval." };
  }
  for (const rule of rules) {
    const row = evaluate(rule, test, inputs, costBps);
    if (!row) return { ...report, rows: [], reason: "The price range exceeds numeric limits." };
    report.rows.push(row);
  }
  report.status = "ready";
  return report;
}
