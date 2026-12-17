export type Market = "crypto" | "stocks";
export const instruments = ([
  ["crypto", "BTC", "Bitcoin"], ["crypto", "ETH", "Ethereum"], ["crypto", "SOL", "Solana"],
  ["crypto", "LINK", "Chainlink"], ["crypto", "AVAX", "Avalanche"],
  ["stocks", "AAPL", "Apple"], ["stocks", "MSFT", "Microsoft"], ["stocks", "NVDA", "NVIDIA"],
  ["stocks", "TSLA", "Tesla"], ["stocks", "SPY", "S&P 500 ETF"], ["stocks", "QQQ", "Nasdaq-100 ETF"],
] as const).map(([market, symbol, name]) => ({market, symbol, name}));
export const sources = {crypto: "Kraken", stocks: "Alpaca IEX"};
export const intervals = [1, 5, 15, 60];
export type Asset = typeof instruments[number];
export type Bar = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type Quote = Omit<Bar, "time"|"close"> & {symbol: string; price: number; eventTime?: number};
export type Evidence = {path: string; hash: string; observedAt: number};
export type Snapshot = {
  asset: string; provider: string; interval: number; retrievedAt: number;
  bars: Bar[]; quotes: Quote[]; evidence: Evidence[];
};
export const change = (q: Quote) => (q.price / q.open - 1) * 100;
export const position = (q: Quote) => q.high === q.low ? 50 : Math.max(0, Math.min(100, 100 * (q.price - q.low) / (q.high - q.low)));
export const usd = (n: number) => n.toLocaleString("en-US", {style:"currency", currency:"USD", maximumFractionDigits: n < 10 ? 4 : 2});
export const percent = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + "%";
export const compact = (n: number) => n.toLocaleString("en-US", {notation:"compact", maximumFractionDigits:2});
export const utc = (ms: number) => new Date(ms).toISOString().slice(11,19);
export const stamp = (ms: number) => new Date(ms).toISOString().slice(0,19).replace("T"," ") + " UTC";
export const maxAge = 45_000;

const day = 86_400_000;
function positive(x: number) { return Number.isFinite(x) && x > 0; }

function validRange(row: Quote | Bar, market: Market) {
  return row != null && [row.open, row.high, row.low].every(positive) && row.low <= row.high &&
    Number.isFinite(row.volume) && row.volume >= 0 && (market !== "stocks" || Number.isSafeInteger(row.volume));
}

// The two local connectors emit ordered, credential-free paths. Bind each
// observation to this watchlist, venue and selection before displaying it.
function validPaths(s: Snapshot, market: Market, symbols: string[]) {
  const [ticker, candles] = s.evidence;
  if (market === "crypto") {
    const pair = (symbol: string) => (symbol === "BTC" ? "XBT" : symbol) + "USD";
    return ticker.path === "/0/public/Ticker?pair=" + symbols.map(pair).join(",") &&
      candles.path === `/0/public/OHLC?pair=${pair(s.asset)}&interval=${s.interval}`;
  }
  if (ticker.path !== `/v2/stocks/snapshots?symbols=${symbols.join(",")}&feed=iex`) return false;
  const timeframe = s.interval === 60 ? "1Hour" : `${s.interval}Min`;
  const path = `/v2/stocks/bars?symbols=${s.asset}&timeframe=${timeframe}&limit=180&sort=desc&feed=iex&adjustment=raw&start=`;
  // Rust computes start seven days before requesting the ticker. The request
  // can cross UTC midnight before the first observation is stamped.
  const start = ticker.observedAt - 7 * day;
  return [start, start - maxAge].some((time) => candles.path === path + new Date(time).toISOString().slice(0, 10));
}

function validQuotes(s: Snapshot, market: Market, symbols: string[]) {
  if (!Array.isArray(s.quotes) || s.quotes.length !== symbols.length) return false;
  const remaining = new Set(symbols);
  const observedAt = s.evidence[0].observedAt;
  for (const quote of s.quotes) {
    if (!validRange(quote, market) || !positive(quote.price) || !remaining.delete(quote.symbol)) return false;
    if (market === "crypto") {
      // Kraken REST ticker reports the last price, without a trade timestamp.
      if (quote.eventTime !== undefined || quote.price < quote.low || quote.price > quote.high) return false;
    } else {
      // An IEX latest trade may lie outside the daily aggregate's range.
      const event = quote.eventTime;
      if (quote.open < quote.low || quote.open > quote.high || event === undefined ||
        !Number.isSafeInteger(event) || event <= 0 || event > observedAt || observedAt - event > 7 * day) return false;
    }
  }
  return true;
}

function validBars(s: Snapshot, market: Market) {
  const crypto = market === "crypto";
  if (!Array.isArray(s.bars) || !s.bars.length || s.bars.length > (crypto ? 240 : 180)) return false;
  const step = s.interval * 60;
  let previous = 0;
  for (const bar of s.bars) {
    if (!validRange(bar, market) || !positive(bar.close) ||
      bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) ||
      !Number.isSafeInteger(bar.time) || bar.time <= 0 || bar.time * 1000 > s.retrievedAt ||
      bar.time % (crypto ? step : 60) !== 0) return false;
    const gap = bar.time - previous;
    if (previous && (crypto ? gap !== step : gap < step)) return false;
    if (!crypto && s.retrievedAt - bar.time * 1000 > 8 * day) return false;
    previous = bar.time;
  }
  // Kraken includes a provisional current bucket. Preserve gaps between IEX sessions.
  return !crypto || s.retrievedAt - previous * 1000 < step * 1000;
}

export function readSnapshot(value: unknown, asset: Asset, interval: number, now: number): Snapshot | null {
  const s = value as Snapshot;
  const symbols: string[] = instruments.filter((item) => item.market === asset.market).map((item) => item.symbol);
  if (!Number.isSafeInteger(now) || now <= 0 || !symbols.includes(asset.symbol) ||
    !s || s.provider !== sources[asset.market] || s.asset !== asset.symbol ||
    s.interval !== interval || !intervals.includes(interval) ||
    !Array.isArray(s.evidence) || s.evidence.length !== 2) return null;
  for (const row of s.evidence) {
    if (!row || typeof row.hash !== "string" || !/^[a-f0-9]{64}$/i.test(row.hash) ||
      !Number.isSafeInteger(row.observedAt) || row.observedAt <= 0 || !Number.isFinite(new Date(row.observedAt).valueOf()) ||
      row.observedAt > now + 2000 || now - row.observedAt >= maxAge) return null;
  }
  if (s.retrievedAt !== s.evidence[1].observedAt || s.evidence[0].observedAt > s.retrievedAt ||
    !validPaths(s, asset.market, symbols) || !validQuotes(s, asset.market, symbols) || !validBars(s, asset.market)) return null;
  return s;
}
