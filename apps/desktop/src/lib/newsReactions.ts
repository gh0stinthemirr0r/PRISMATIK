import type {Source, SourceEvent} from "./newsSources.ts";
import { isNews, type NewsId } from "./context.ts";
import { instruments, maxAge, readSnapshot, type Asset, type Snapshot } from "./markets.ts";
import { coreSession } from "./stockSessions.ts";

const minute = 60_000;
const bin = 15 * minute;
const earliest = Date.UTC(2026, 0);
export const horizons = [15, 60, 240] as const;
export type Horizon = typeof horizons[number];
export type Cohort = "all" | "elevated" | "ordinary";
export type NewsEvent = {
  topic: NewsId; at: number; observedAt: number; hash: string; ratio: number; tone?: number;
  momentum?: number; toneHash?: string;
};
type PriceBar = { open: number; close: number; observedAt: number; hash?:string };
export type Prices = {
  symbol: string; step: number; offset: number; hash: string;
  bars: Map<number, PriceBar>; cutoff: number;
};
type Window = {
  start: number; end: number; open: number; close: number; change: number; observedAt: number; hashes?:string[];
};
type Sample = {
  event: NewsEvent | SourceEvent; after: Window; before?: Window;
  benchmark?: { change: number; hash: string; excess: number };
};

// A replay file is a separate, unverified price source. It cannot enter the
// market sweep, stateful forecast study, portfolio or order workflow.
// https://www.ssga.com/us/en/individual/capabilities/equities/sector-investing/select-sector-etfs
export const sectorEtfs = Object.entries({
  XLC: "Communication Services", XLY: "Consumer Discretionary", XLP: "Consumer Staples",
  XLE: "Energy", XLF: "Financials", XLV: "Health Care", XLI: "Industrials",
  XLB: "Materials", XLRE: "Real Estate", XLK: "Technology", XLU: "Utilities",
}).map(([symbol, name]) => ({ symbol, name, market: "stocks", fileOnly: true } as const));
export const maxPriceFiles = instruments.length + sectorEtfs.length;
export const maxPriceBytes = 2 * 1024 * 1024;
const fields = ["symbol", "time", "observedAt", "open", "close"];
export async function priceFile(buffer: ArrayBuffer, now: number): Promise<Prices> {
  if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > maxPriceBytes ||
      !Number.isSafeInteger(now) || now < earliest || now > 8_640_000_000_000_000) {
    throw Error("Check the date and choose a file of at most 2 MiB.");
  }
  let rows: unknown, text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    rows = JSON.parse(text);
  } catch { throw Error("Choose UTF-8 JSON containing completed price bars."); }
  if (!Array.isArray(rows) || !rows.length || rows.length > 10_000) {
    throw Error("Use an array of 1 to 10,000 price bars per symbol.");
  }
  // JSON.parse collapses repeated keys. Count only colons outside strings.
  let keys = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") keys++;
  }
  if (keys !== fields.length * rows.length) throw Error("Use the five price fields once per bar.");
  const symbol = rows[0]?.symbol;
  if (![...instruments, ...sectorEtfs].some(asset => asset.symbol === symbol)) {
    throw Error("Choose a watchlist symbol or a supported US sector ETF.");
  }
  const bars = new Map<number, PriceBar>();
  let last = 0, cutoff = 0;
  for (const [i, row] of rows.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row) || row.symbol !== symbol ||
        !fields.every(field => Object.hasOwn(row, field))) {
      throw Error("Row " + (i + 1) + " needs all five fields and the same symbol.");
    }
    const { time, observedAt, open, close } = row;
    if (!Number.isSafeInteger(time) || time < earliest || time % bin || time <= last ||
        !Number.isSafeInteger(observedAt) || observedAt < time + bin || observedAt <= cutoff || observedAt > now ||
        ![open, close].every(n => Number.isFinite(n) && n > 0)) {
      throw Error("Row " + (i + 1) + " has invalid prices, order or receipt time.");
    }
    bars.set(time, { open, close, observedAt });
    last = time;
    cutoff = observedAt;
  }
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { symbol, step: bin, offset: 0, bars, cutoff, hash };
}

function livePrices(asset: Asset, s: Snapshot, now: number): Prices | null {
  if (!readSnapshot(s, asset, s.interval, now) || s.retrievedAt > now) return null;
  const step = s.interval * minute;
  const stock = asset.market === "stocks";
  const lastTrade = s.quotes.find(q => q.symbol === asset.symbol)?.eventTime;
  if (stock && (!lastTrade || now - lastTrade >= maxAge || coreSession(lastTrade) !== "open")) return null;
  const offset = s.bars[0].time * 1000 % step;
  if (offset && !(stock && step === 60 * minute && offset === 30 * minute)) return null;
  // The snapshot may straddle a rollover. Never turn a provisional tail into
  // a completed bar merely because the display clock has advanced.
  const cutoff = s.evidence[0].observedAt;
  const bars = new Map<number, PriceBar>();
  let latest = 0;
  for (const bar of s.bars) {
    const start = bar.time * 1000;
    if (start % step !== offset) return null;
    if (start + step > cutoff) break;
    bars.set(start, { open: bar.open, close: bar.close, observedAt: s.retrievedAt });
    latest = start + step;
  }
  if (!latest || now - latest >= step) return null;
  return { symbol: asset.symbol, step, offset, cutoff: s.retrievedAt, bars, hash: s.evidence[1].hash };
}

// Workspace memory only. Never replace an observation with a revision from
// a later sweep or give a historical candle an earlier receipt timestamp.
export function rememberPrices(cache:Map<string,Prices>, snapshot:Snapshot, now:number) {
  const asset=instruments.find(a=>a.symbol===snapshot.asset);
  const current=asset&&livePrices(asset,snapshot,now);
  if(!current)return;
  const prev=cache.get(current.symbol);
  const bars=prev && prev.step===current.step && prev.offset===current.offset?prev.bars:new Map<number,PriceBar>();
  if(prev && prev.cutoff>=current.cutoff)return;
  for(const [time,bar] of current.bars)if(!bars.has(time))bars.set(time,{...bar,hash:current.hash});
  if(bars.size>2048){
    const oldest=[...bars.keys()].sort((a,b)=>a-b).slice(0,bars.size-2048);
    for(const time of oldest)bars.delete(time);
  }
  cache.set(current.symbol,{...current,bars});
}

function observations(events: NewsEvent[], topic: NewsId, now: number) {
  const first = new Map<number, NewsEvent>();
  if (!isNews(topic) || !Number.isSafeInteger(now) || now <= 0 || now > 8_640_000_000_000_000) return [];
  for (const e of events) {
    if (!e || e.topic !== topic || !Number.isSafeInteger(e.at) || e.at <= 0 || e.at % bin ||
        !Number.isSafeInteger(e.observedAt) || e.observedAt < e.at + bin || e.observedAt > now ||
        typeof e.hash !== "string" || !/^[a-f0-9]{64}$/.test(e.hash) ||
        !Number.isFinite(e.ratio) || e.ratio < 0 || (e.tone !== undefined && !Number.isFinite(e.tone)) ||
        (e.momentum !== undefined && !Number.isFinite(e.momentum)) ||
        (e.toneHash !== undefined && (typeof e.toneHash !== "string" || !/^[a-f0-9]{64}$/.test(e.toneHash)))) continue;
    // Corrections to the same bin cannot replace its first observed state.
    if (e.observedAt < (first.get(e.at)?.observedAt ?? Infinity)) first.set(e.at, e);
  }
  return [...first.values()].sort((a, b) => a.observedAt - b.observedAt || a.at - b.at);
}

function measure(series: Prices, start: number, end: number): Window | undefined {
  const hashes=new Set<string>();
  let observedAt=0;
  for (let t = start; t < end; t += series.step) {
    const bar = series.bars.get(t);
    if (!bar || bar.observedAt < t + series.step || bar.observedAt > series.cutoff) return;
    observedAt=Math.max(observedAt,bar.observedAt);
    if(bar.hash)hashes.add(bar.hash);
  }
  const { open } = series.bars.get(start)!;
  const { close } = series.bars.get(end - series.step)!;
  const change = (close / open - 1) * 100;
  if (!Number.isFinite(change)) return;
  return { start, end, open, close, change, observedAt, ...(hashes.size?{hashes:[...hashes]}:{}) };
}

function mean(values: number[]) {
  return values.length ? values.reduce((sum, n) => sum + n / values.length, 0) : null;
}

function summarize(samples: Sample[]) {
  const paired = samples.filter(s => s.before);
  const matched = samples.filter(s => s.benchmark);
  const moves = samples.map(s => s.after.change).sort((a, b) => a - b);
  const middle = Math.floor(moves.length / 2);
  return {
    count: moves.length, average: mean(moves), up: moves.filter(m => m > 0).length,
    median: !moves.length ? null : moves.length % 2 ? moves[middle] : moves[middle-1] / 2 + moves[middle] / 2,
    paired: paired.length, before: mean(paired.map(s => s.before!.change)), after: mean(paired.map(s => s.after.change)),
    matched: matched.length, excess: mean(matched.map(s => s.benchmark!.excess)),
  };
}

export function reactions(snapshots: Snapshot[], events: NewsEvent[], topic: NewsId, now: number,
  horizon: Horizon, cohort: Cohort = "all", history?: Prices[]) {
  return measureEvents(snapshots,observations(events, topic, now), now, horizon, cohort, history);
}

// Comparison events have already passed their own provider-specific date,
// receipt and deduplication rules. They do not require a GDELT article bin.
export function sourceReactions(snapshots: Snapshot[], events: SourceEvent[], anchor:Source, now:number,
  horizon:Horizon, history?:Prices[], captured?:Map<string,Prices>) {
  const eligible=events.filter(e=>e.topic===anchor && e.anchor.reading.provider===anchor &&
    e.anchor.state==="event" && e.observedAt===e.anchor.reading.observedAt && e.observedAt<=now);
  return measureEvents(snapshots,eligible,now,horizon,"all",history,captured);
}

function measureEvents(snapshots:Snapshot[],eligible:(NewsEvent|SourceEvent)[],now:number,
  horizon:Horizon,cohort:Cohort,history?:Prices[],captured?:Map<string,Prices>) {
  const selected = (e: NewsEvent|SourceEvent) => cohort === "all" || (e.ratio!==undefined && (e.ratio >= 2) === (cohort === "elevated"));
  const duration = horizon * minute;
  const sessions = new Map<number, boolean>();
  let pending: { received: number; start: number; end: number } | undefined;
  function regular(time: number) {
    if (!sessions.has(time)) sessions.set(time, coreSession(time) === "open");
    return sessions.get(time)!;
  }
  // Never add sector symbols to a live watchlist, even when given a snapshot
  // with a coincidentally matching ticker. Only explicitly loaded files count.
  const sectors = sectorEtfs.filter(asset => history?.some(p => p.symbol === asset.symbol));
  const base = [...instruments, ...sectors].map(asset => {
    const { symbol, market } = asset;
    const stock = market === "stocks";
    const benchmark = stock ? "SPY" : "BTC";
    const samples: Sample[] = [];
    const skipped = { pending: 0, gaps: 0, overlap: 0, outside: 0 };
    const row = { asset, benchmark, samples, skipped, hash: undefined, interval: undefined };
    const source = !history && snapshots.find(s => s.asset === symbol);
    const file = history?.find(p => p.symbol === symbol);
    // The archive's "Known by" slider can predate the end of an imported
    // series. Only use bars actually received by that earlier cutoff.
    const input = history ? file && { ...file, cutoff: Math.min(file.cutoff, now) }
      : source && !("fileOnly" in asset) && livePrices(asset, source, now);
    const seen=!history && captured?.get(symbol);
    const prices=seen && input && seen.hash===input.hash && seen.cutoff===input.cutoff &&
      seen.step===input.step && seen.offset===input.offset ? seen : input;
    if (!history && stock && !regular(now)) return { ...row, issue: "Outside US hours" };
    if (!prices) return { ...row, issue: history ? "No local bars" : source ? "No fresh bars" : "No feed" };
    if (!horizons.includes(horizon) || duration % prices.step) return { ...row, issue: "Need shorter bars" };
    let previousEnd = 0;
    for (const event of eligible) {
      const included = selected(event);
      const cutoff = Math.floor((event.observedAt - prices.offset) / prices.step) * prices.step + prices.offset;
      const start = cutoff + prices.step;
      const end = start + duration;
      // Do not substitute tomorrow's open or the next available tick for
      // missing data. A four-hour comparison cannot cross a US closure.
      if (stock && (!regular(event.observedAt) || !regular(end - 1))) {
        if (included) skipped.outside++;
        continue;
      }
      if (start < previousEnd) {
        if (included) skipped.overlap++;
        continue;
      }
      if (end > prices.cutoff) {
        if (included && !history) {
          skipped.pending++;
          if (!pending || end < pending.end) pending = { received: event.observedAt, start, end };
        } else if (included) skipped.gaps++;
        continue;
      }
      const after = measure(prices, start, end);
      if (!after) {
        if (included) skipped.gaps++;
        continue;
      }
      // Assign disjoint price windows before filtering cohorts. A comparison
      // window can be absent even when the forward outcome is available.
      if (included) {
        const prior = cutoff - duration;
        const before = prior >= previousEnd && (!stock || regular(prior))
          ? measure(prices, prior, cutoff) : undefined;
        samples.push({ event, after, before });
      }
      previousEnd = end;
    }
    return { ...row, issue: "", hash: prices.hash, interval: prices.step / minute };
  });
  const rows = base.map(row => {
    if (row.asset.symbol !== row.benchmark) {
      const reference = base.find(r => r.asset.symbol === row.benchmark)!;
      const byBin = new Map(reference.samples.map(s => [s.event.at, s.after]));
      for (const sample of row.samples) {
        const match = byBin.get(sample.event.at);
        if (!match || match.start !== sample.after.start || match.end !== sample.after.end || !reference.hash) continue;
        sample.benchmark = { change: match.change, hash: match.hashes?.join(" · ")??reference.hash, excess: sample.after.change - match.change };
      }
    }
    return { ...row, stats: summarize(row.samples) };
  });
  return { rows, events: eligible.filter(selected).length, total: eligible.length, pending };
}
