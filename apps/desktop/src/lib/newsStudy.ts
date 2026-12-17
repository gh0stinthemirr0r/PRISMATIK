import { isNews, newsIds, type NewsId, type ContextReading } from "./context.ts";
import { coreSession } from "./stockSessions.ts";
import { maxAge, sources, type Snapshot } from "./markets.ts";

// Prospective, non-overlapping observations only. No order or model interface.
// A topic's share of all monitored news is a measure of attention, not tone.
const hour = 3_600_000;
export const minimumGroup = 20;
const horizonTolerance = 60_000;
export type Attention = { bin: number; ratio: number; elevated: boolean };
export type Mark = { at: number; price: number; hash: string };
type Estimate = { conditional: number; unconditional: number };
type Trial = Attention & {
  observed: number; hash: string; start: Mark; due: number; forecast: Estimate | null;
};
type Result = Trial & { end: Mark; move: number; hit: boolean };
export type Study = { topic?:NewsId; pending?: Trial; results: Result[]; missed: number; lastBin: number; lastAt: number };
export const emptyStudy = (): Study => ({results: [], missed: 0, lastBin: 0, lastAt: 0});

// The caller has already validated the fixed GDELT schema. Use the ingestion
// time as the earliest possible information cutoff, never the article bin time.
export function attention(reading: ContextReading | undefined, now: number): Attention | null {
  if (!reading?.asOf || !isNews(reading.provider) || !reading.coverage) return null;
  const { observedAt, coverage: c, value } = reading;
  const bin = Date.parse(reading.asOf);
  if (!Number.isSafeInteger(bin) || !Number.isSafeInteger(now) || !Number.isSafeInteger(observedAt) ||
      bin % 900000 || bin + 900000 > observedAt || observedAt > now || now - bin > hour ||
      now - observedAt >= 20 * 60000 || c.bins < 8 || c.priorHits < 10 ||
      c.total < Math.max(1,value) || c.priorTotal < c.priorHits || c.minutes !== 15) return null;
  const ratio = (value / c.total) / (c.priorHits / c.priorTotal);
  if (!Number.isFinite(ratio) || ratio < 0) return null;
  return {bin, ratio, elevated: ratio >= 2};
}

export function summarize(study: Study) {
  const groups = [{n: 0, hits: 0}, {n: 0, hits: 0}];
  let scored = 0, conditional = 0, unconditional = 0;
  for (const r of study.results) {
    const group = groups[Number(r.elevated)];
    group.n++;
    if (r.hit) group.hits++;
    if (r.forecast) {
      scored++;
      conditional += (Number(r.hit) - r.forecast.conditional) ** 2;
      unconditional += (Number(r.hit) - r.forecast.unconditional) ** 2;
    }
  }
  return {groups, scored, scores: scored ? {conditional: conditional/scored, unconditional: unconditional/scored} : null};
}

function estimate(study: Study, elevated: boolean): Estimate | null {
  const {groups} = summarize(study);
  if (groups.some(g => g.n < minimumGroup)) return null;
  const group = groups[Number(elevated)];
  // Identical Laplace smoothing for both models. Freeze both before seeing the outcome.
  return {
    conditional: (group.hits+1)/(group.n+2),
    unconditional: (groups[0].hits+groups[1].hits+1)/(groups[0].n+groups[1].n+2)
  };
}

// Called only for validated live watchlist snapshots from the shared sweep.
// Never backfill missing labels from historical bars, replay or a later quote.
export function advanceStudy(study: Study, news: ContextReading | undefined, snapshot: Snapshot, now: number, topic: NewsId="gdelt"): Study {
  const stock = topic !== "gdelt";
  if(study.topic && study.topic!==topic) return study;
  if (news && news.provider !== topic || snapshot.provider !== (stock ? sources.stocks : sources.crypto)) return study;
  const evidence = snapshot.evidence[0];
  const quote = snapshot.quotes.find(q => q.symbol === (stock?"SPY":"BTC"));
  if (!evidence || !quote || snapshot.retrievedAt > now) return study;
  const mark = {at: evidence.observedAt, price: quote.price, hash: evidence.hash};
  return stock ? advanceEquity(study,news,mark,quote.eventTime,now) : advanceMark(study,news,mark,now);
}

// Both the transaction time and the observation time must qualify. A new
// retrieval of yesterday's last trade is never a prospective equity mark.
export function advanceEquity(study:Study,news:ContextReading|undefined,mark:Mark,event:number|undefined,now:number):Study {
  if(study.topic==="gdelt"||news?.provider==="gdelt"||study.topic&&news&&news.provider!==study.topic)return study;
  if (event===undefined || !Number.isSafeInteger(event) || event>mark.at || now-event>=maxAge ||
      coreSession(event)!=="open" || coreSession(mark.at)!=="open") return study;
  if (study.pending) {
    if(event<study.pending.due) return study;
  } else if (!news || event<=news.observedAt ||
    coreSession(mark.at+hour+horizonTolerance)!=="open") return study;
  return advanceTrial(study,news,mark,now);
}

export type NewsTable = Partial<Record<NewsId,{on:boolean;reading?:ContextReading}>>;
// Compare only observations of the same most recent 15-minute interval.
// Do not imply a rank for a missing, stale or off-cycle topic.
export function rankUS(table:NewsTable,now:number) {
  const available=newsIds.flatMap(id=>{
    const ref=table[id];
    if(id==="gdelt"||!ref?.on||ref.reading?.provider!==id)return [];
    const signal=attention(ref.reading,now);
    return signal?[{...signal,id,hits:ref.reading.value}]:[];
  });
  const newest=Math.max(...available.map(v=>v.bin));
  return available.filter(v=>v.bin===newest).sort((a,b)=>b.ratio-a.ratio||a.id.localeCompare(b.id));
}

// The caller chooses the isolated study and its observation clock. Historical
// replay uses recorded marks directly and cannot synthesize a live snapshot.
export function advanceMark(study: Study, news: ContextReading | undefined, mark: Mark, now: number): Study {
  if ((study.topic&&study.topic!=="gdelt") || (news&&news.provider!=="gdelt")) return study;
  return advanceTrial(study,news,mark,now);
}

function advanceTrial(study: Study, news: ContextReading | undefined, mark: Mark, now: number): Study {
  if(study.topic&&news&&study.topic!==news.provider)return study;
  const {at, price} = mark;
  if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(at) || !Number.isSafeInteger(now) ||
      at <= study.lastAt || at > now || now-at >= maxAge) return study;
  const pending = study.pending;
  if (pending) {
    if (at < pending.due) return study;
    if (at - pending.due > horizonTolerance) return {...study, pending: undefined, lastAt: at, missed: study.missed+1};
    const move = (price - pending.start.price) / pending.start.price;
    if (!Number.isFinite(move)) return study;
    // Subtraction can lose a few ulps at the boundary for decimal USD quotes.
    const result = {...pending, end: mark, move, hit: Math.abs(move) + 2*Number.EPSILON >= .005};
    return {...study, pending: undefined, lastAt: at, results: [...study.results.slice(-255),result]};
  }
  const signal = attention(news,now);
  if (!news || !isNews(news.provider) || !signal || at <= news.observedAt || signal.bin <= study.lastBin) return study;
  return {...study, topic:news.provider, lastAt: at, lastBin: signal.bin, pending: {
    ...signal, observed: news.observedAt, hash: news.hash, start: mark, due: at+hour,
    forecast: estimate(study,signal.elevated)
  }};
}
