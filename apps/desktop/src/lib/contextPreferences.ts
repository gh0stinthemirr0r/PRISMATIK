import type { ContextProvider } from "./context.ts";
import { missing, type Readiness } from "./feedPolicy.ts";

// Only existing recurring feeds are eligible. Never turn a one-off check, a
// collector window or a newly added source into permission to start polling.
const recurring: readonly ContextProvider[] = [
  "coingecko", "coinbase", "alpha-vantage", "finnhub", "fred", "sec-edgar", "cftc",
  "finnhub-news", "finnhub-crypto", "bls-cpi", "sec-filings",
];
const key = "prismatik:context:v1";
type Preferences = Partial<Record<ContextProvider, number>>;

export function contextPreferences(storage: () => Pick<Storage, "getItem" | "setItem"> = () => localStorage) {
  function read(): Preferences {
    try {
      const raw = storage().getItem(key);
      if (!raw || raw.length > 512) return {};
      const rows: unknown = JSON.parse(raw);
      if (!rows || typeof rows !== "object" || Array.isArray(rows) ||
          Object.entries(rows).some(([id, at]) => !recurring.includes(id as ContextProvider) ||
            !Number.isSafeInteger(at) || at <= 0)) return {};
      return rows as Preferences;
    } catch { return {}; }
  }
  function save(rows: Preferences) {
    try { storage().setItem(key, JSON.stringify(rows)); }
    catch { /* Storage denial leaves active feeds in this tab only. */ }
  }
  function remember(id: ContextProvider, at?: number) {
    if (!recurring.includes(id)) return;
    const rows = read();
    if (at === undefined) delete rows[id];
    else if (Number.isSafeInteger(at) && at > 0) rows[id] = at;
    else return;
    save(rows);
  }
  function resume(info: Readiness | null, now: number) {
    const eligible = new Map<ContextProvider, number>();
    if (!info?.built || info.offline || !info.store || !Number.isSafeInteger(now)) return eligible;
    const rows = read();
    let changed = false;
    for (const id of recurring) {
      const at = rows[id];
      if (!at) continue;
      if (at > now || missing(id, info)) {
        delete rows[id];
        changed = true;
      } else eligible.set(id, at);
    }
    if (changed) save(rows);
    return eligible;
  }
  return { read, remember, resume };
}
