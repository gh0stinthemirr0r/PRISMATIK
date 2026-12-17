// The GDELT comparison pools prior bins and excludes the current one.
export type ContextCoverage = {
  total: number;
  priorHits: number;
  priorTotal: number;
  bins: number;
  minutes: number;
};

// Shared by the local middleware and UI. The source's own date may precede retrieval.
export type ContextReading = {
  provider: string;
  observedAt: number;
  hash: string;
  metric: string;
  value: number;
  unit: string;
  asOf?: string | null;
  coverage?: ContextCoverage;
};

const count = (metric:string)=>({metric,unit:"articles",format:"count",date:"utc",keyed:false} as const);
export const topics = {
  gdelt: count("Bitcoin news mentions"),
  "gdelt-us-stocks": count("US stock market"),
  "gdelt-us-jobs": count("US jobs"),
  "gdelt-us-prices": count("US inflation"),
  "gdelt-us-energy": count("US energy"),
  "gdelt-us-tech": count("US technology"),
  "gdelt-us-trade": count("US trade"),
  "gdelt-us-weather": count("US weather"),
} as const;
export type NewsId = keyof typeof topics;
export const newsIds = Object.keys(topics) as NewsId[];
export function isNews(id:string):id is NewsId { return Object.hasOwn(topics,id); }
export const studyLink=(id:NewsId)=>"/workspace?market="+(id==="gdelt"?"crypto&asset=BTC":"stocks&asset=SPY")+"&interval=15&view=news&study="+id;
// Different clocks and units from GDELT, with their own policies and budgets.
export const releases = {
  "finnhub-news": { metric: "Market news", unit: "articles", format: "count", date: "utc", keyed: true },
  "finnhub-crypto": { metric: "Crypto news", unit: "articles", format: "count", date: "utc", keyed: true },
  "bls-cpi": { metric: "US CPI-U", unit: "index", format: "index", date: "day", keyed: false },
  "sec-filings": { metric: "Apple 8-K", unit: "filings", format: "positive", date: "day", keyed: true },
} as const;
export type ReleaseId = keyof typeof releases;
export const releaseIds = Object.keys(releases) as ReleaseId[];
export function isRelease(id:string):id is ReleaseId { return Object.hasOwn(releases,id); }
export const contextCooldown = (id:string) => id === "bls-cpi" ? 3_600_000 : 60_000;
export const contextSchema = {
  coingecko: { metric: "BTC spot", unit: "USD", format: "price", date: "utc", keyed: true },
  coinbase: { metric: "BTC-USD spot", unit: "USD", format: "price", date: "none", keyed: false },
  "alpha-vantage": { metric: "AAPL quote", unit: "USD", format: "price", date: "day", keyed: true },
  finnhub: { metric: "AAPL quote", unit: "USD", format: "price", date: "utc", keyed: true },
  fred: { metric: "10Y Treasury yield", unit: "%", format: "yield", date: "day", keyed: true },
  "sec-edgar": { metric: "Apple total assets", unit: "USD", format: "positive", date: "day", keyed: true },
  cftc: { metric: "Gold futures open interest", unit: "contracts", format: "positive", date: "day", keyed: false },
  ...topics,
  ...releases,
} as const;
export type ContextProvider = keyof typeof contextSchema;
export const contextProviders = Object.keys(contextSchema) as ContextProvider[];
export function isContextProvider(id: string): id is ContextProvider {
  return Object.hasOwn(contextSchema, id);
}

const fields = new Set(["provider", "observedAt", "hash", "metric", "value", "unit", "asOf", "coverage"]);
const coverageFields = ["total", "priorHits", "priorTotal", "bins", "minutes"] as const;
export const contextMaxAge = 45_000;

function readCoverage(input: unknown, hits: number): ContextCoverage | null {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== coverageFields.length) return null;
  const data = input as ContextCoverage;
  if (!coverageFields.every(key => Object.hasOwn(data, key) && Number.isSafeInteger(data[key]))) return null;
  const { total, priorHits, priorTotal, bins, minutes } = data;
  // A fixed 24-hour timeline has room for one current and at most 95 prior
  // quarter-hour bins, each with a positive article denominator.
  if (total <= 0 || hits > total || priorTotal < bins || priorHits < 0 || priorHits > priorTotal ||
      bins < 2 || bins > 95 || minutes !== 15) return null;
  return { total, priorHits, priorTotal, bins, minutes };
}

export function readContext(value: unknown, provider: string, now: number): ContextReading | null {
  if (!isContextProvider(provider) || !value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !fields.has(key)) || !Number.isSafeInteger(now) || now <= 0) return null;
  const reading = value as ContextReading;
  const { observedAt, hash, metric, unit, asOf } = reading;
  const schema = contextSchema[provider];
  const n = reading.value;
  if (reading.provider !== provider || metric !== schema.metric || unit !== schema.unit ||
      typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) ||
      !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now ||
      observedAt > 8_640_000_000_000_000 || now - observedAt >= contextMaxAge || !Number.isFinite(n)) return null;
  switch (schema.format) {
    case "index": if (n <= 0 || n > 1e6) return null; break;
    case "price": if (n <= 0 || n > 1e9) return null; break;
    case "yield": if (n < -100 || n > 100) return null; break;
    case "positive": if (!Number.isSafeInteger(n) || n <= 0) return null; break;
    case "count": if (!Number.isSafeInteger(n) || n < 0) return null; break;
  }
  if (schema.date === "none") {
    if (asOf != null) return null;
  } else {
    if (typeof asOf !== "string" || asOf.length !== (schema.date === "day" ? 10 : 20)) return null;
    const asOfMs = Date.parse(asOf);
    if (!Number.isFinite(asOfMs) || asOfMs <= 0 || asOfMs > observedAt) return null;
    if (isNews(provider) && (asOfMs % 900000 || asOfMs + 900000 > observedAt)) return null;
    const iso = new Date(asOfMs).toISOString();
    if (asOf !== (schema.date === "day" ? iso.slice(0, 10) : iso.slice(0, 19) + "Z")) return null;
    if (provider === "finnhub-news" || provider === "finnhub-crypto") {
      if (n > 1000 || asOfMs !== Math.floor(observedAt / 3_600_000) * 3_600_000 - 3_600_000) return null;
    }
    if (provider === "bls-cpi") {
      const seen = new Date(observedAt), period = new Date(asOfMs);
      const lag = (seen.getUTCFullYear()-period.getUTCFullYear())*12+seen.getUTCMonth()-period.getUTCMonth();
      if (period.getUTCDate() !== 1 || lag < 1 || lag > 3) return null;
    }
    if (provider === "sec-filings" && (n > 10000 || Math.floor(observedAt / 86400000) - asOfMs / 86400000 > 120)) return null;
  }
  const result = { provider, observedAt, hash, metric, value: n, unit, ...(asOf == null ? {} : { asOf }) };
  if (!Object.hasOwn(reading, "coverage")) return result;
  if (!isNews(provider) || !asOf) return null;
  const coverage = readCoverage(reading.coverage, n);
  if (!coverage || Date.parse(asOf) + coverage.minutes * 60_000 > observedAt) return null;
  return { ...result, coverage };
}
