import { maxAge, sources, type Evidence, type Market, type Quote } from "./markets.ts";

type Reply = { provider: string; retrievedAt: number; evidence: [Evidence] };
export type Catalog = Reply & { symbols: string[] };
export type WatchQuotes = Reply & { quotes: Quote[] };
export const watchBatchSize = 20;
export const catalogLimit = 4096;

export function validSymbol(market: Market, symbol: unknown): symbol is string {
  if (typeof symbol !== "string") return false;
  if (market === "stocks") return /^[A-Z]{1,5}(?:\.[A-Z])?$/.test(symbol);
  return market === "crypto" && /^[A-Z0-9]{1,12}$/.test(symbol) &&
    symbol !== "XBT" && symbol !== "XDG" && symbol !== "USD";
}
export function validSymbols(market: Market, symbols: unknown): symbols is string[] {
  return Array.isArray(symbols) && symbols.length > 0 && symbols.length <= watchBatchSize &&
    Array.from(symbols).every(s => validSymbol(market, s)) && new Set(symbols).size === symbols.length;
}
function exact(value: unknown, keys: string[]) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
const stocksPath = (symbols: string[]) => "/v2/stocks/snapshots?symbols=" + symbols.join(",") + "&feed=iex";
const pair = (s: string) => (s === "BTC" ? "XBT" : s === "DOGE" ? "XDG" : s) + "USD";

function validReply(input: unknown, market: Market, key: "symbols" | "quotes", now: number, path: string) {
  if (!exact(input, ["provider", "retrievedAt", "evidence", key]) ||
      !Number.isSafeInteger(now) || now <= 0 || now > 8_640_000_000_000_000) return false;
  const data = input as Reply;
  const t = data.retrievedAt;
  if (data.provider !== sources[market] || !Number.isSafeInteger(t) || t <= 0 || t > now ||
      now - t >= maxAge || !Array.isArray(data.evidence) || data.evidence.length !== 1) return false;
  const evidence = data.evidence[0];
  return exact(evidence, ["path", "observedAt", "hash"]) && evidence.observedAt === t &&
    evidence.path === path && typeof evidence.hash === "string" && /^[a-f0-9]{64}$/.test(evidence.hash);
}

export function readCatalog(value: unknown, market: Market, now: number, symbol?: string): Catalog | null {
  const crypto = market === "crypto";
  if (crypto ? symbol !== undefined : !validSymbol(market, symbol)) return null;
  const path = crypto ? "/0/public/AssetPairs" : stocksPath([symbol!]);
  if (!validReply(value, market, "symbols", now, path)) return null;
  const catalog = value as Catalog;
  const list = catalog.symbols;
  if (!Array.isArray(list) || !list.length || list.length > catalogLimit ||
      (!crypto && (list.length !== 1 || list[0] !== symbol))) return null;
  for (let i = 0; i < list.length; i++) {
    if (!validSymbol(market, list[i]) || (i && list[i] <= list[i - 1])) return null;
  }
  return catalog;
}

export function readWatchQuotes(value: unknown, market: Market, symbols: string[], now: number): WatchQuotes | null {
  if (!validSymbols(market, symbols)) return null;
  const stock = market === "stocks";
  const path = stock ? stocksPath(symbols) : "/0/public/Ticker?pair=" + symbols.map(pair).join(",");
  if (!validReply(value, market, "quotes", now, path)) return null;
  const data = value as WatchQuotes;
  const quotes = data.quotes;
  if (!Array.isArray(quotes) || !quotes.length || quotes.length > symbols.length ||
      (!stock && quotes.length !== symbols.length)) return null;
  const fields = ["symbol", "price", "open", "high", "low", "volume"];
  if (stock) fields.push("eventTime");
  let previous = -1;
  for (const q of quotes) {
    if (!exact(q, fields) || ![q.open, q.high, q.low, q.price].every(v => Number.isFinite(v) && v > 0) ||
        !Number.isFinite(q.volume) || q.volume < 0 || q.low > q.high) return null;
    // A partial IEX batch can omit symbols, never reorder, duplicate or add them.
    const index = symbols.indexOf(q.symbol);
    if (index <= previous) return null;
    previous = index;
    if (stock) {
      const event = q.eventTime;
      if (!Number.isSafeInteger(q.volume) || q.open < q.low || q.open > q.high || event === undefined ||
          !Number.isSafeInteger(event) || event <= 0 || event > data.retrievedAt ||
          data.retrievedAt - event > 7 * 86_400_000) return null;
    } else if (q.price < q.low || q.price > q.high) return null;
  }
  return data;
}
