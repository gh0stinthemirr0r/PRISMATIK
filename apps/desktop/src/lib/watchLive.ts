import { terminalFetch } from "./terminalFetch.ts";
import type { Issue } from "./feed.ts";
import { tabNonce } from "./localTab.ts";
import { maxAge, type Market, type Quote } from "./markets.ts";
import { maxItems, watchId, type WatchItem } from "./watchlists.ts";
import { readCatalog, readWatchQuotes, validSymbol, watchBatchSize } from "./watchWire.ts";

export type WatchRow = {
  status: "disabled" | "loading" | "ready" | "stale" | "busy" | "missing" | "error";
  quote?: Quote; observedAt?: number; hash?: string; issue?: Issue;
};
export type WatchRows = Record<string, WatchRow>;
type Failure = Issue | "catalog";
type Request = (path: string, signal: AbortSignal) => Promise<unknown>;
type Runtime = { request?: Request; clock?: () => number; visibility?: Document | null };
const problems = new Set<Failure>(["credentials", "denied", "entitlement", "policy", "offline",
  "busy", "data", "unavailable", "missing", "catalog"]);

async function requestJSON(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await terminalFetch("/__watch/" + path, {
    method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
    headers: { "X-Prismatik-Desk": "1", "X-Prismatik-Tab": tabNonce() },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.headers.get("content-type")?.includes("application/json")) return { error: "missing" };
  const text = await response.text();
  if (text.length > 256 * 1024) return { error: "data" };
  const raw = JSON.parse(text);
  return response.ok || raw?.error ? raw : { error: "unavailable" };
}

function failure(value: unknown): Failure | undefined {
  if (!value || typeof value !== "object" || !("error" in value)) return;
  return problems.has(value.error as Failure) ? value.error as Failure : "unavailable";
}

// Kraken supplies a spot USD directory. IEX only provides an exact lookup.
// A query string is never forwarded as an arbitrary vendor request.
export async function discoverWatch(market: Market, query: string, enabled: boolean, signal: AbortSignal,
    runtime: Runtime = {}): Promise<WatchItem[] | Issue | "disabled" | "invalid"> {
  if (enabled !== true) return "disabled";
  if (signal.aborted || typeof query !== "string" || (market !== "stocks" && market !== "crypto")) return "invalid";
  const symbol = market === "stocks" ? query.trim().toUpperCase() : undefined;
  if (market === "stocks" && !validSymbol(market, symbol)) return "invalid";
  try {
    const raw = await (runtime.request ?? requestJSON)(market + "/catalog" + (symbol ? "/" + symbol : ""), signal);
    if (signal.aborted) return "unavailable";
    const issue = failure(raw);
    if (issue) return issue === "catalog" ? "data" : issue;
    const catalog = readCatalog(raw, market, (runtime.clock ?? Date.now)(), symbol);
    return catalog?.symbols.map(symbol => ({ market, symbol })) ?? "data";
  } catch { return "unavailable"; }
}

// One cancellable lane per enabled market. Build each lane exclusively from
// the active list handed to this subscription. Never merge into the desk's
// price, scan, paper or evidence state.
export function watchQuotes(items: readonly WatchItem[], enabled: Record<Market, boolean>,
    update: (rows: WatchRows) => void, runtime: Runtime = {}) {
  const doc = runtime.visibility === undefined ? (typeof document === "undefined" ? null : document) : runtime.visibility;
  const clock = runtime.clock ?? Date.now;
  const request = runtime.request ?? requestJSON;
  const unique = new Map<string, WatchItem>();
  for (const item of items) {
    if (unique.size >= maxItems) break;
    if (item && validSymbol(item.market, item.symbol)) {
      unique.set(watchId(item), { market: item.market, symbol: item.symbol });
    }
  }
  const switches = { crypto: enabled.crypto === true, stocks: enabled.stocks === true };
  let current: AbortController | undefined;
  function visibility() {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    if (doc?.hidden) { update({}); return; }
    const rows: WatchRows = {};
    for (const [key, item] of unique) rows[key] = { status: switches[item.market] ? "loading" : "disabled" };
    let expiry: ReturnType<typeof setTimeout> | undefined;
    // Expiry is independent of fetch completion, including a hung request.
    function publish() {
      if (signal.aborted) return;
      clearTimeout(expiry);
      const now = clock();
      let next = Infinity;
      for (const [key, row] of Object.entries(rows)) {
        if (row.status !== "ready" || !row.quote || row.observedAt === undefined) continue;
        const at = row.quote.eventTime ?? row.observedAt;
        if (now < row.observedAt || now >= at + maxAge) {
          rows[key] = { status: "stale", observedAt: row.observedAt, hash: row.hash };
        } else next = Math.min(next, at + maxAge);
      }
      if (Number.isFinite(next)) expiry = setTimeout(publish, next - now);
      update({ ...rows });
    }
    signal.addEventListener("abort", () => clearTimeout(expiry), { once: true });
    publish();
    function start(market: Market) {
      const requested = [...unique.values()].filter(item => item.market === market).map(i => i.symbol);
      if (!switches[market] || !requested.length || signal.aborted) return;
      let symbols = requested;
      let needsCatalog = market === "crypto", recovered = false;
      let offset = 0, failures = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      const schedule = (ms: number) => {
        if (!signal.aborted) timer = setTimeout(() => void step(), ms);
      };
      const key = (symbol: string) => watchId({ market, symbol });
      function problem(issue: Issue, batch: string[]) {
        const retry = issue === "busy" || issue === "unavailable" || issue === "data";
        const affected = retry && issue === "data" ? batch : symbols;
        for (const symbol of affected) {
          rows[key(symbol)] = { status: issue === "busy" ? "busy" : "error", issue };
        }
        publish();
        if (retry) {
          failures = Math.min(5, failures + 1);
          schedule(Math.min(60_000, 5000 * 2 ** (failures - 1)));
        }
      }
      async function step() {
        if (signal.aborted || doc?.hidden) return;
        if (needsCatalog) {
          const all = await discoverWatch(market, "", true, signal, runtime);
          if (signal.aborted || doc?.hidden) return;
          if (typeof all === "string") return problem(all === "disabled" || all === "invalid" ? "missing" : all, requested);
          const available = new Set(all.map(item => item.symbol));
          symbols = requested.filter(symbol => available.has(symbol));
          for (const symbol of requested) if (!available.has(symbol)) rows[key(symbol)] = { status: "missing" };
          publish();
          if (!symbols.length || signal.aborted) return;
          needsCatalog = false;
          offset = 0;
          schedule(recovered ? 2500 : 1500);
          return;
        }
        const batch = symbols.slice(offset, offset + watchBatchSize);
        offset = (offset + batch.length) % symbols.length;
        let raw: unknown;
        try { raw = await request(market + "/quotes/" + batch.join(","), signal); }
        catch { raw = { error: "unavailable" }; }
        if (signal.aborted || doc?.hidden) return;
        const issue = failure(raw);
        if (issue === "catalog") {
          if (market !== "crypto" || recovered) return problem("missing", batch);
          // Reacquire once if a local worker restarted. A second failure
          // requires an explicit new subscription, avoiding a discovery loop.
          recovered = needsCatalog = true;
          for (const symbol of symbols) rows[key(symbol)] = { status: "loading" };
          publish();
          schedule(2500);
          return;
        }
        if (issue) return problem(issue, batch);
        const result = readWatchQuotes(raw, market, batch, clock());
        if (!result) return problem("data", batch);
        const { observedAt, hash } = result.evidence[0];
        const quotes = new Map(result.quotes.map(q => [q.symbol, q]));
        for (const symbol of batch) {
          const quote = quotes.get(symbol);
          rows[key(symbol)] = quote ? { status: "ready", observedAt, hash, quote } : { status: "missing" };
        }
        failures = 0;
        recovered = false;
        publish();
        schedule(Math.max(2500, Math.ceil(15_000 / Math.ceil(symbols.length / watchBatchSize))));
      }
      schedule(0);
    }
    start("crypto");
    start("stocks");
  }
  doc?.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    doc?.removeEventListener("visibilitychange", visibility);
    current?.abort();
  };
}
