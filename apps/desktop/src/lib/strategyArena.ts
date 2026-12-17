import { instruments, intervals, maxAge, readSnapshot, type Asset, type Bar, type Snapshot } from "./markets.ts";
import { contiguousBars, monitorRules } from "./strategy.ts";
import type { PaperAccount, PaperReceipt } from "./paper.ts";

// Independent long/cash simulations. There is no order, account, storage or network API here.
// Every strategy has one fixed cash allocation per instrument, including inactive sources.
export const allocation = 1_000;
export const frameLimit = 360;
export const strategies = [
  { id: "hold", name: "Buy & hold", rule: "Buy at the first eligible next close. Keep every position open." },
  { id: "trend", name: "SMA trend", rule: "Hold while the 5-bar average close exceeds the 20-bar average." },
  { id: "breakout", name: "Breakout", rule: "Enter above the prior 20 highs. Exit below the prior 10 lows." },
  { id: "reversion", name: "Mean reversion", rule: "Enter 1.5 standard deviations below the 20-bar mean. Exit at the mean." },
  { id: "momentum", name: "Price momentum", rule: "Hold while the close is above both the close 12 bars ago and the 5-bar average." },
  { id: "rsi", name: "RSI rebound", rule: "Enter below 30 and exit at 55 on a 14-bar RSI using simple average gains and losses." },
  { id: "volume", name: "Volume surge", rule: "Enter above 5 prior highs with more than 1.5× the prior 20-bar mean volume. Exit below the 5-bar average." },
  { id: "blend", name: "Majority", rule: "Hold when at least two of SMA trend, breakout and mean reversion target long from this strategy’s position." },
  { id: "adaptive", name: "Regime switch", rule: "Use SMA trend in a rising regime, mean reversion in a range and cash in a falling regime." },
] as const;

export const phases = ["Rising", "Range", "Falling", "Gap"] as const;
type Phase = typeof phases[number];
type SignalPhase = Exclude<Phase, "Gap">;
const buckets = () => ({ Rising: 0, Range: 0, Falling: 0, Gap: 0 });
const mean = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length;
const lookback = 21;
const tie = 32 * Number.EPSILON;

// The input ends at the signal close. No provisional OHLC or fill bar enters this calculation.
function targets(window: Bar[], held: boolean[]) {
  const prior = window.slice(0, -1);
  const last = window[lookback - 1];
  const scale = Math.max(...window.map(bar => bar.close));
  const offsets = window.map(bar => (bar.close - last.close) / scale);
  const changes = offsets.slice(1).map((v, i) => v - offsets[i]);
  const path = changes.reduce((n, v) => n + Math.abs(v), 0);
  const efficiency = path > 0 ? -offsets[0] / path : 0;
  const phase: SignalPhase = efficiency >= 1 / 3 ? "Rising" : efficiency <= -1 / 3 ? "Falling" : "Range";
  const slow = mean(offsets.slice(1));
  const fast = mean(offsets.slice(-5));
  const sigma = Math.sqrt(mean(offsets.slice(1).map(n => (n - slow) ** 2)));
  const trend = fast - slow > tie;
  const above = (n: number) => last.close > Math.max(...prior.slice(-n).map(b => b.high));
  const below = last.close < Math.min(...prior.slice(-10).map(b => b.low));
  const recent = changes.slice(-14);
  const gains = recent.reduce((n, v) => n + Math.max(0, v), 0);
  const losses = recent.reduce((n, v) => n + Math.max(0, -v), 0);
  const rsi = gains + losses ? 100 * gains / (gains + losses) : 50;
  const volumeScale = Math.max(last.volume, ...prior.map(bar => bar.volume));
  const surge = volumeScale > 0 && last.volume / volumeScale > 1.5 * mean(prior.map(b => b.volume / volumeScale));
  const next = strategies.map(({ id }, i) => {
    const breakout = held[i] ? !below : above(20);
    const revert = held[i] ? slow > tie : slow - 1.5 * sigma > tie;
    switch (id) {
      case "hold": return true;
      case "trend": return trend;
      case "breakout": return breakout;
      case "reversion": return revert;
      case "momentum": return offsets[8] < -tie && fast < -tie;
      case "rsi": return rsi < (held[i] ? 55 : 30);
      case "volume": return held[i] ? fast <= tie : above(5) && surge;
      case "blend": return [trend, breakout, revert].filter(Boolean).length >= 2;
      case "adaptive": return phase === "Rising" ? trend : phase === "Range" && revert;
    }
  });
  return { phase, next };
}

interface Slot {
  active: boolean;
  symbol: string;
  closeAt: number;
  signalAt: number;
  retrievedAt: number;
  expiresAt: number;
  price: number;
  held: boolean[];
  next: boolean[];
  values: number[];
  /** Pre-fee cash committed to the currently open position in each strategy. */
  basis: number[];
  phase: SignalPhase;
}

export interface ArenaFrame {
  at: number;
  closeAt: number;
  symbol: string;
  phase: Phase | "Start";
  net: number[];
  drawdown: number[];
}

interface Fill {
  symbol: string;
  direction: "Buy" | "Sell";
  price: number;
  fee: number;
  signalAt: number;
  closeAt: number;
  recordedAt: number;
}

function emptySample() {
  return { count: 0, wins: 0, losses: 0, gains: 0, loss: 0, meanPct: 0, m2: 0 };
}
type Sample = ReturnType<typeof emptySample>;

// Record exactly one return on a full exit. The opening allocation already
// includes its entry charge and the exit mark is net of the closing charge.
function complete(sample: Sample, basis: number, proceeds: number): Sample {
  const raw = proceeds - basis;
  const pnl = Math.abs(raw) <= 64 * Number.EPSILON * Math.max(basis, proceeds) ? 0 : raw;
  const count = sample.count + 1;
  const pct = 100 * pnl / basis;
  const delta = pct - sample.meanPct;
  const meanPct = sample.meanPct + delta / count;
  return {
    count, wins: sample.wins + Number(pnl > 0), losses: sample.losses + Number(pnl < 0),
    gains: sample.gains + Math.max(pnl, 0), loss: sample.loss + Math.min(pnl, 0),
    meanPct, m2: sample.m2 + delta * (pct - meanPct),
  };
}

/** Equal weight per closed trade. No extrapolation to a yearly rate. */
export function closedMetrics(sample: Sample) {
  const { count, wins, losses, gains, loss, meanPct, m2 } = sample;
  const sd = count > 1 ? Math.sqrt(Math.max(0, m2) / (count - 1)) : null;
  // Very small roundoff after repeated ratio multiplication is not dispersion.
  const meaningful = sd !== null && sd > 1e-9 * Math.max(1, Math.abs(meanPct));
  return {
    count, winRate: count ? 100 * wins / count : null,
    meanWin: wins ? gains / wins : null, meanLoss: losses ? loss / losses : null,
    expectancy: count ? (gains + loss) / count : null, meanPct: count ? meanPct : null, sd,
    ratio: count >= 5 && meaningful ? meanPct / sd : null,
  };
}

interface Account {
  equity: number;
  peak: number;
  worst: number;
  fees: number;
  sides: number;
  long: number;
  pnl: ReturnType<typeof buckets>;
  closed: Sample;
  latest: Fill[];
}

export interface ArenaBook {
  initial: number;
  accounts: Account[];
  counts: ReturnType<typeof buckets>;
  steps: number;
  frames: ArenaFrame[];
}

export interface Arena {
  interval: number;
  costBps: number;
  startedAt: number | null;
  intents: Intent[];
  slots: Partial<Record<string, Slot>>;
  books: Partial<Record<string, ArenaBook>>;
  issues: Partial<Record<string, string>>;
}

export function createArena(interval: number, costBps = 10): Arena {
  if (!intervals.includes(interval) || !Number.isInteger(costBps) || costBps < 0 || costBps > 100) {
    throw new RangeError("Unsupported interval or cost assumption.");
  }
  return { interval, costBps, startedAt: null, intents: [], slots: {}, books: {}, issues: {} };
}

export const members = (scope: string) =>
  instruments.filter(a => scope === "all" || scope === a.market || a.symbol === scope);

interface Intent {
  symbol: string;
  closeAt: number;
  from: number;
  until: number;
  changes: number[];
}

// Match approvals against what this tab knew at that instant. Retain only
// categorical intent and its valid window, never ticker data or receipts.
function recordIntents(arena: Arena, previous: Arena, now: number) {
  const trail = previous.intents.slice();
  for (const { symbol } of instruments) {
    const before = previous.slots[symbol], after = arena.slots[symbol];
    if (!after || before === after) continue;
    const prior = trail.findLastIndex(item => item.symbol === symbol);
    if (!after.active) {
      if (prior >= 0 && before?.active) {
        const intent = trail[prior];
        trail[prior] = { ...intent, until: Math.min(intent.until, now) };
      }
      continue;
    }
    const until = Math.min(after.expiresAt, after.closeAt + arena.interval * 60_000);
    if (prior >= 0 && trail[prior].from === after.signalAt && trail[prior].closeAt === after.closeAt) {
      trail[prior] = { ...trail[prior], until };
    } else {
      trail.push({
        symbol, closeAt: after.closeAt, from: after.signalAt, until,
        changes: after.next.map((target, i) => Number(target) - Number(after.held[i])),
      });
    }
  }
  arena.intents = trail.slice(-frameLimit);
}

type OperatorRow = Pick<PaperReceipt, "symbol" | "side" | "at" | "interval" | "source" | "rule"> & {
  entry?: PaperReceipt["source"];
  model?: string;
  signalAt: number | null;
  direction: PaperReceipt["side"] | null;
  result: "Unmatched" | "No change" | "Aligned" | "Opposite";
};

export function compareOperator(arena: Arena, paper: PaperAccount | null, scope: string, index: number, now: number) {
  if (!paper || !Array.isArray(paper.history) || !strategies[index]) return null;
  const symbols = new Set<string>(members(scope).map(a => a.symbol));
  const entries = new Map<string, PaperReceipt>();
  const seen = new Set<string>();
  const rows: OperatorRow[] = [];
  // Server receipts arrive newest first. Pair entries in ledger order, even
  // when two fills share a timestamp or the local clock was adjusted.
  for (const row of paper.history.slice(0, 50).reverse()) {
    if (!row || arena.startedAt === null || row.status !== "filled" || !symbols.has(row.symbol) ||
        !Number.isSafeInteger(row.at) || row.at <= arena.startedAt || row.at > now ||
        (row.side !== "buy" && row.side !== "sell") || seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.side === "buy") entries.set(row.symbol, row);
    const entry = entries.get(row.symbol);
    if (row.side === "sell") entries.delete(row.symbol);
    const intent = row.interval === arena.interval && arena.intents.findLast(item =>
      item.symbol === row.symbol && item.closeAt === row.barEnd && item.from < row.at && row.at < item.until);
    const change = intent ? intent.changes[index] : null;
    const result = change === null ? "Unmatched" : change === 0 ? "No change" :
      (change > 0) === (row.side === "buy") ? "Aligned" : "Opposite";
    rows.push({
      symbol: row.symbol, side: row.side, at: row.at, interval: row.interval,
      entry: entry?.source, source: row.source, model: row.decision?.model, rule: row.rule,
      signalAt: intent ? intent.from : null, result,
      direction: change === null || !change ? null : change > 0 ? "buy" : "sell",
    });
  }
  const count = (label: OperatorRow["result"]) => rows.filter(item => item.result === label).length;
  return {
    rows: rows.reverse(), aligned: count("Aligned"), opposite: count("Opposite"),
    unchanged: count("No change"), unmatched: count("Unmatched"),
  };
}

function seed(scope: string, slot: Slot): ArenaBook {
  const initial = allocation * members(scope).length;
  const accounts = strategies.map(() => ({
    equity: initial, peak: initial, worst: 0, fees: 0, sides: 0, long: 0, pnl: buckets(), closed: emptySample(), latest: [],
  }));
  const start: ArenaFrame = {
    at: slot.signalAt, closeAt: slot.closeAt, symbol: slot.symbol, phase: "Start",
    net: strategies.map(() => 0), drawdown: strategies.map(() => 0),
  };
  return { initial, accounts, counts: buckets(), steps: 0, frames: [start] };
}

function updateBook(book: ArenaBook, before: Slot, after: Slot, phase: Phase, costs: number[]) {
  const accounts = book.accounts.map((account, i) => {
    const delta = after.values[i] - before.values[i];
    const equity = account.equity + delta;
    const peak = Math.max(account.peak, equity);
    const direction = Number(after.held[i]) - Number(before.held[i]);
    const fills = account.latest;
    const fill: Fill = {
      symbol: after.symbol, direction: direction > 0 ? "Buy" : "Sell",
      price: after.price, fee: costs[i], signalAt: before.signalAt,
      closeAt: after.closeAt, recordedAt: after.signalAt,
    };
    return {
      equity, peak, worst: Math.max(account.worst, 100 * (1 - equity / peak)),
      fees: account.fees + costs[i], sides: account.sides + Math.abs(direction),
      long: account.long + direction,
      pnl: { ...account.pnl, [phase]: account.pnl[phase] + delta },
      closed: direction < 0 ? complete(account.closed, before.basis[i], after.values[i]) : account.closed,
      latest: direction ? [fill, ...fills.slice(0, 11)] : fills,
    };
  });
  const frame: ArenaFrame = {
    at: after.signalAt, closeAt: after.closeAt, symbol: after.symbol, phase,
    net: accounts.map(a => 100 * (a.equity / book.initial - 1)),
    drawdown: accounts.map(a => 100 * (a.equity / a.peak - 1)),
  };
  return {
    ...book, accounts, steps: book.steps + 1,
    counts: { ...book.counts, [phase]: book.counts[phase] + 1 },
    frames: [...book.frames.slice(1 - frameLimit), frame],
  };
}

// Only mutate a private working copy. A new mark applies the previously queued
// target AFTER repricing existing holdings. Missed closes cancel all pending sides.
function mark(arena: Arena, asset: Asset, window: Bar[], observed: number, now: number, expiresAt: number | null) {
  const symbol = asset.symbol;
  const bar = window[lookback - 1];
  const closeAt = (bar.time + arena.interval * 60) * 1000;
  const previous = arena.slots[symbol];
  if (previous && (closeAt < previous.closeAt || now < previous.signalAt || observed <= previous.retrievedAt)) return;
  const consecutive = previous?.active &&
    contiguousBars(previous.closeAt / 1000 - arena.interval * 60, bar.time, arena.interval, asset.market) &&
    previous.signalAt < closeAt && (expiresAt === null || now < previous.expiresAt);
  const held = consecutive ? previous.next : previous?.held ?? strategies.map(() => false);
  const costs: number[] = [];
  const values = strategies.map((_, i) => {
    const gross = (previous?.values[i] ?? allocation) *
      (previous?.held[i] && closeAt !== previous.closeAt ? bar.close / previous.price : 1);
    const fee = previous && previous.held[i] !== held[i] ? gross * arena.costBps / 10_000 : 0;
    costs.push(fee);
    return gross - fee;
  });
  if (values.some(n => !Number.isFinite(n) || n < 1e-9 || n > 1e12)) {
    suspend(arena, symbol, "Price movement exceeds simulation limits.");
    return;
  }
  // Lock the first completed observation for a bar. A revised close cannot
  // rewrite its signal, reset its cost basis or create a second fill.
  if (previous && previous.closeAt === closeAt) {
    arena.slots[symbol] = { ...previous, active: true, retrievedAt: observed, expiresAt: expiresAt ?? now,
      signalAt: previous.active && now < previous.expiresAt ? previous.signalAt : now };
    return;
  }
  const slot: Slot = {
    active: true, symbol, closeAt, signalAt: now, retrievedAt: observed, expiresAt: expiresAt ?? now,
    basis: held.map((long, i) => previous && long ? (previous.held[i] ? previous.basis[i] : previous.values[i]) : 0),
    price: bar.close, held, values, ...targets(window, held),
  };
  arena.slots[symbol] = slot;
  for (const scope of ["all", asset.market, symbol]) {
    const book = arena.books[scope] ?? seed(scope, slot);
    arena.books[scope] = previous ? updateBook(book, previous, slot, consecutive ? previous.phase : "Gap", costs) : book;
  }
}

function suspend(arena: Arena, symbol: string, reason?: string) {
  const slot = arena.slots[symbol];
  if (slot?.active) arena.slots[symbol] = { ...slot, active: false };
  if (reason) arena.issues[symbol] = reason;
}

// A split request may return the next completed candle before the ticker
// leg (or latest IEX trade) has crossed that close. Wait only for that exact
// boundary and never refresh the original decision's expiry from this data.
function awaitingTick(slot: Slot, data: Snapshot, asset: Asset, now: number) {
  const step = data.interval * 60;
  const expected = slot.closeAt + step * 1000;
  if (!slot.active || now >= slot.expiresAt || now < expected || now >= expected + step * 1000 ||
      data.retrievedAt <= slot.retrievedAt || data.retrievedAt < expected || data.retrievedAt > now ||
      !readSnapshot(data, asset, data.interval, now)) return false;
  const tradeAt = asset.market === "stocks"
    ? data.quotes.find(q => q.symbol === slot.symbol)?.eventTime
    : data.evidence[0].observedAt;
  if (tradeAt === undefined || tradeAt >= expected || now - tradeAt >= maxAge) return false;
  const end = data.bars.findLastIndex(bar => (bar.time + step) * 1000 <= now) + 1;
  if (end < lookback || data.bars[end - 1].time * 1000 !== slot.closeAt || data.bars[end - 1].volume <= 0) return false;
  const window = data.bars.slice(end - lookback, end);
  return window.every((bar, i) => !i || contiguousBars(window[i - 1].time, bar.time, data.interval, asset.market));
}

/** One complete sweep view, including the most recent observation per symbol.
 * Supply an empty list or collecting=false on suspension. No bars are backfilled. */
export function advanceArena(previous: Arena, snapshots: readonly Snapshot[], now: number, collecting = true): Arena {
  const arena: Arena = { ...previous, slots: { ...previous.slots }, books: { ...previous.books }, issues: {} };
  const unique = new Map<string, Snapshot>();
  if (collecting && Number.isSafeInteger(now) && now > 0) {
    arena.startedAt ??= now;
    for (const data of snapshots) {
      if (data?.interval !== arena.interval) continue;
      const prior = unique.get(data.asset);
      if (!prior || data.retrievedAt > prior.retrievedAt) unique.set(data.asset, data);
    }
  }
  for (const asset of instruments) {
    const { symbol } = asset;
    const data = unique.get(symbol);
    if (!data) {
      suspend(arena, symbol);
      continue;
    }
    const slot = arena.slots[symbol];
    // The display clock can tick across a bucket boundary before its next
    // sweep arrives. Keep a fresh queued decision, never promote the old
    // provisional candle or consume a newer response before its timestamp.
    if (slot?.active && now >= slot.retrievedAt && now < slot.expiresAt &&
        (data.retrievedAt === slot.retrievedAt || (now < data.retrievedAt && data.retrievedAt <= now + 2000)) &&
        readSnapshot(data, asset, arena.interval, now)) continue;
    if (slot && awaitingTick(slot, data, asset, now)) {
      arena.issues[symbol] = "Waiting for a post-close ticker or trade.";
      continue;
    }
    const signal = monitorRules(data, now);
    if (signal.status !== "ready" || !signal.closeAt) {
      suspend(arena, symbol, signal.reason);
      continue;
    }
    const quote = data.quotes.find(q => q.symbol === symbol);
    const tickerAt = data.evidence[0].observedAt;
    const tradeAt = asset.market === "stocks" ? quote?.eventTime : tickerAt;
    if (tradeAt === undefined || tradeAt < signal.closeAt || now - tradeAt >= maxAge) {
      suspend(arena, symbol, "Waiting for a fresh trade after the bar closed.");
      continue;
    }
    if (slot && data.retrievedAt <= slot.retrievedAt) {
      if (data.retrievedAt < slot.retrievedAt || !slot.active) suspend(arena, symbol, "Waiting for a new sweep.");
      continue;
    }
    const end = data.bars.findIndex(bar => (bar.time + arena.interval * 60) * 1000 === signal.closeAt) + 1;
    if (end < lookback || data.bars[end - 1].volume <= 0) {
      suspend(arena, symbol, "Waiting for a completed bar with volume.");
      continue;
    }
    mark(arena, asset, data.bars.slice(end - lookback, end), data.retrievedAt, now, tradeAt + maxAge);
  }
  recordIntents(arena, previous, now);
  return arena;
}

/** A separate, explicit reconstruction from the currently observed history.
 * Only the selected symbol is reported. Historical observation times are unknown. */
export function replayArena(data: Snapshot, now: number, costBps = 10): Arena | null {
  const asset = instruments.find(item => item.symbol === data?.asset);
  if (!asset || !readSnapshot(data, asset, data.interval, now) || data.retrievedAt > now) return null;
  const arena = createArena(data.interval, costBps);
  const step = data.interval * 60;
  let run = 0;
  for (let i = 0; i < data.bars.length; i++) {
    const bar = data.bars[i];
    const closeAt = (bar.time + step) * 1000;
    if (closeAt > data.evidence[0].observedAt) break;
    run = i > 0 && contiguousBars(data.bars[i - 1].time, bar.time, data.interval, asset.market) ? run + 1 : 1;
    if (run < lookback || !bar.volume) continue;
    mark(arena, asset, data.bars.slice(i + 1 - lookback, i + 1), closeAt, closeAt, null);
    if (arena.issues[asset.symbol]) return null;
  }
  return arena.books[asset.symbol]?.steps ? arena : null;
}
