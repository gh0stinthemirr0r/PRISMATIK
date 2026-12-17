import { tabNonce } from "./localTab.ts";
import { terminalFetch } from "./terminalFetch.ts";

const states = ["missing", "invalid", "early", "expired", "configured"] as const;
const standingUntil = Date.parse("9999-12-31T23:59:59Z");
export type KrakenStatus = {
  state: typeof states[number]; from: number; until: number;
  built: boolean; store: boolean; managed: boolean; standing: boolean;
};
export type KrakenAction = "approved-24h" | "approved-standing" | "revoke";

export function readKrakenStatus(input: unknown): KrakenStatus | null {
  const value = input as KrakenStatus;
  if (!value || !states.includes(value.state) ||
      ![value.built, value.store, value.managed, value.standing].every(v => typeof v === "boolean") ||
      ![value.from, value.until].every(v => Number.isSafeInteger(v) && v >= 0 && v <= standingUntil)) return null;
  const { state, from, until, built, store, managed, standing } = value;
  if (standing !== (managed && until === standingUntil)) return null;
  if (state === "missing" || state === "invalid") {
    if (from !== 0 || until !== 0) return null;
  } else if (from >= until || (managed && !/^\d{13}$/.test(String(from)))) return null;
  return { state, from, until, built, store, managed, standing };
}

// The server remains authoritative. A local clock can close the window
// sooner, but cannot make an unverified or future policy active.
export function reviewState(status: KrakenStatus, now: number) {
  if (status.state !== "configured") return status.state;
  if (now >= status.until) return "expired";
  return now >= status.from ? "configured" : "early";
}

export function reviewLabel(status: KrakenStatus, now: number) {
  const phase = reviewState(status, now);
  if (phase === "missing") return status.managed ? "Permission revoked" : "Permission required";
  if (phase === "invalid") return "Invalid source policy";
  if (phase === "expired") return "Permission expired";
  if (phase === "early") return "Permission starts later";
  return status.standing ? "Approved until revoked" : status.managed ? "Time-limited approval" : "External policy";
}

export function reviewAllowed(status: KrakenStatus, action: KrakenAction, now: number) {
  if (!Number.isSafeInteger(now) || now <= 0) return false;
  const phase = reviewState(status, now);
  if (action === "revoke") return status.managed && status.from > 0;
  if (action !== "approved-24h" && action !== "approved-standing") return false;
  return phase === "missing" || phase === "expired" ||
    (phase === "configured" && status.managed && !status.standing && action === "approved-standing");
}

async function post(signal: AbortSignal, request: typeof terminalFetch, extra?: Record<string, string>) {
  signal.throwIfAborted();
  const response = await request("/__market/setup/kraken", {
    method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
    headers: { "X-Prismatik-Desk": "1", ...extra },
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw Error("unavailable");
  const status = readKrakenStatus(await response.json());
  signal.throwIfAborted();
  if (!status) throw Error("unavailable");
  return status;
}

export function inspectKraken(signal: AbortSignal, request = terminalFetch) {
  return post(signal, request);
}

/** A user-confirmed mutation is never retried. Independently check the
 * resulting local revision before offering to use the permission. */
export async function changeKraken(status: KrakenStatus, action: KrakenAction, confirmed: boolean,
    signal: AbortSignal, request = terminalFetch) {
  if (confirmed !== true || !readKrakenStatus(status) || !reviewAllowed(status, action, Date.now())) throw Error("denied");
  const result = await post(signal, request, {
    "X-Prismatik-Tab": tabNonce(),
    "X-Prismatik-Kraken": action,
    "X-Prismatik-Revision": String(action === "revoke" ? status.from : status.until),
  });
  const current = await inspectKraken(signal, request);
  if (!current.managed || current.state !== result.state || !result.managed ||
      current.from !== result.from || current.until !== result.until) throw Error("changed");
  if (action === "revoke") {
    if (current.state !== "missing") throw Error("changed");
  } else if (reviewState(current, Date.now()) !== "configured" ||
      (action === "approved-standing" ? !current.standing : current.standing || current.until - current.from !== 86_400_000)) {
    throw Error("changed");
  }
  return current;
}
