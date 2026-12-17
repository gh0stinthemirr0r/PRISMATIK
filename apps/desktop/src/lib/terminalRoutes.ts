import { isContextProvider } from "./context.ts";
import { instruments } from "./markets.ts";
import { validSymbol, validSymbols } from "./watchWire.ts";

const fixed = new Set([
  "/__market/setup/alpaca", "/__market/setup/kraken", "/__watch/crypto/catalog",
  "/__context/status", "/__news/history", "/__news/stop",
  "/__session/open", "/__session/pulse", "/__session/close",
  "/__paper/status", "/__paper/performance", "/__paper/risk", "/__paper/feeds",
  "/__paper/approve", "/__paper/decline", "/__paper/discard",
  "/__coach/status", "/__coach/new", "/__coach/returning", "/__coach/disconnect", "/__coach/forget",
]);
export const allowed = new Set([
  "desk", "tab", "sequence", "visibility", "session", "kraken", "revision", "scan",
  "effort", "model", "share", "book", "review", "risk", "votes", "limits", "news", "feeds",
].map(name => "x-prismatik-" + name));

// Relative paths only. In particular, the larger watchlist universe never
// extends the set of symbols accepted for research or paper review.
export function knownPath(path: string) {
  if (typeof path !== "string" || path.length > 320 || /[^A-Za-z0-9_.,/-]/.test(path)) return false;
  if (fixed.has(path)) return true;
  if (path.startsWith("/__context/")) return isContextProvider(path.slice("/__context/".length));
  const catalog = "/__watch/stocks/catalog/";
  if (path.startsWith(catalog)) return validSymbol("stocks", path.slice(catalog.length));
  const watch = /^\/__watch\/(crypto|stocks)\/quotes\/([A-Z0-9.,]+)$/.exec(path);
  if (watch) return validSymbols(watch[1] === "crypto" ? "crypto" : "stocks", watch[2].split(","));
  const market = /^\/__market\/(crypto|stocks)\/([A-Z]{2,5})\/(1|5|15|60)$/.exec(path);
  if (market) return instruments.some(i => i.market === market[1] && i.symbol === market[2]);
  const desk = /^\/__research\/([A-Z]{2,5})\/(0|[1-9]\d{0,2})$/.exec(path)
    ?? /^\/__paper\/preview\/([A-Z]{2,5})\/(1|5|15|60)\/\d{13}\/(0|[1-9]\d{0,6})\/(trend|breakout|reversion|consensus|ai-\d{1,3})$/.exec(path);
  if (desk) return instruments.some(i => i.symbol === desk[1]);
  return /^\/__coach\/lesson\/\d{1,3}\/(hold|trend|reversion|breakout)\/[012]$/.test(path)
    || /^\/__coach\/brief\/\d{1,3}\/[01]{3}$/.test(path);
}
