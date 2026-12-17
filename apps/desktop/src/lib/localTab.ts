import { terminalFetch } from "./terminalFetch.ts";
import { effortHeaders, type Effort } from "./modelChoice.ts";

// Browser memory only. A reload intentionally ends this tab's authorization.
let nonce = "";
export function tabNonce() {
  if (!nonce) nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)),
    n => n.toString(16).padStart(2, "0")).join("");
  return nonce;
}
export async function coachRequest(path: string, signal?: AbortSignal, effort: Effort = "default") {
  const response = await terminalFetch("/__coach/" + path, { method:"POST", credentials:"omit", cache:"no-store",
    headers:{"X-Prismatik-Tab":tabNonce(), ...effortHeaders(effort)}, signal:signal ?? AbortSignal.timeout(10000) });
  if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("unavailable");
  const result = await response.json();
  if (!response.ok || result?.error) throw new Error(result?.error ?? "unavailable");
  return result;
}
