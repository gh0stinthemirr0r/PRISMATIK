import { terminalFetch } from "./terminalFetch.ts";
import { writable } from "svelte/store";
import { tabNonce } from "./localTab.ts";
import { readSnapshot, type Market, type Asset, type Snapshot } from "./markets.ts";

type Preferences = Pick<Storage, "getItem" | "setItem">;
const key = (market: Market) => "prismatik:feed:" + market;
// Store only explicit switch choices. The connector still checks access on
// each request. Temporary failures and policy diagnostics never update these.
export function marketPreferences(local: () => Preferences = () => localStorage,
    tab: () => Preferences = () => sessionStorage) {
  function read(market: Market) {
    for (const storage of [local, tab]) {
      try {
        const saved = storage().getItem(key(market));
        if (saved !== null) return saved === "true";
      } catch { /* Fall back to the current tab or the initial settings. */ }
    }
    return market === "crypto";
  }
  function save(market: Market, value: boolean) {
    try {
      local().setItem(key(market), String(value));
      return true;
    } catch {
      try { tab().setItem(key(market), String(value)); } catch { /* Memory only. */ }
      return false;
    }
  }
  return { read, save };
}
const preferences = marketPreferences();
const initial = () => ({ crypto: preferences.read("crypto"), stocks: preferences.read("stocks") });
export const feeds = writable(initial(), (_set, update) => {
  if (typeof window === "undefined") return;
  const sync = (event: StorageEvent) => {
    try { if (event.storageArea !== window.localStorage) return; }
    catch { return; }
    for (const market of ["crypto", "stocks"] as const) {
      if (event.key === key(market) || event.key === null) {
        update(state => ({ ...state, [market]: event.newValue === "true" }));
      }
    }
  };
  window.addEventListener("storage", sync);
  return () => window.removeEventListener("storage", sync);
});
export const temporaryFeeds = writable({ crypto: false, stocks: false });
export const marketChecks=writable<Partial<Record<Market,{at:number;issue?:Issue}>>>({});
export function enable(market: Market, value: boolean) {
  feeds.update(state => ({...state, [market]:value}));
  const saved = preferences.save(market, value);
  temporaryFeeds.update(state => ({ ...state, [market]: !saved }));
}
export const issues = {
  credentials: "Start the local Alpaca connector with your paper keys, then try again.",
  denied: "Alpaca rejected the credentials. Check that the key and secret belong to the same paper account.",
  entitlement: "Check that your Alpaca account has IEX market data access.",
  policy: "This feed needs an active, reviewed source policy on the local connector.",
  offline: "Market connections are disabled in offline mode.",
  busy: "The provider is busy. Retrying shortly.",
  data: "The source returned incomplete or out-of-date data. No prices are being displayed.",
  unavailable: "The local connector could not complete the request. Check your connection and try again.",
  missing: "The local market connector is unavailable. Start PRISMATIK with the market bridge installed.",
};
export type Issue = keyof typeof issues;
export async function requestSnapshot(asset: Asset, interval: number, signal: AbortSignal, scan = false): Promise<Snapshot | Issue> {
  const result=await readMarket(asset,interval,signal,scan);
  if(!signal.aborted){
    const state=typeof result==="string"?{at:Date.now(),issue:result}:{at:result.evidence[0].observedAt};
    marketChecks.update(all=>({...all,[asset.market]:state}));
  }
  return result;
}
async function readMarket(asset: Asset, interval: number, signal: AbortSignal, scan: boolean): Promise<Snapshot | Issue> {
  try {
    const response = await terminalFetch("/__market/" + asset.market + "/" + asset.symbol + "/" + interval, {
      signal, method: "POST", headers: {"X-Prismatik-Desk":"1","X-Prismatik-Tab":tabNonce(),
        ...(scan?{"X-Prismatik-Scan":asset.symbol}:{})}, cache: "no-store", credentials:"omit",
    });
    if (!response.headers.get("content-type")?.includes("application/json")) return "missing";
    const result = await response.json();
    if (result?.error && Object.hasOwn(issues, result.error)) return result.error as Issue;
    return response.ok ? readSnapshot(result, asset, interval, Date.now()) ?? "data" : "unavailable";
  } catch { return "unavailable"; }
}
