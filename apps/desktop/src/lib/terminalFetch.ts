import { invoke, isTauri } from "@tauri-apps/api/core";
import { knownPath, allowed } from "./terminalRoutes.ts";

type Reply = { status: number; body: string };

async function nativePost(path: string, headers: Record<string, string>, signal?: AbortSignal | null) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  let cancel: (() => void) | undefined;
  try {
    const reply = await new Promise<Reply>((resolve, reject) => {
      cancel = () => {
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        void invoke("terminal_cancel", { id }).catch(() => {});
      };
      signal?.addEventListener("abort", cancel, { once: true });
      invoke<Reply>("terminal_request", { id, path, headers }).then(resolve, () => reject(new Error("unavailable")));
    });
    signal?.throwIfAborted();
    if (!reply || !Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599 ||
        (reply.status >= 300 && reply.status < 400) || typeof reply.body !== "string") throw new Error("unavailable");
    const empty = reply.status === 204 || reply.status === 205;
    if (empty && reply.body) throw new Error("unavailable");
    return new Response(empty ? null : reply.body, {
      status: reply.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } finally {
    if (cancel) signal?.removeEventListener("abort", cancel);
  }
}

/** Bodyless local terminal POST. A failed IPC request must never be replayed
 * over HTTP, particularly when the ledger outcome is unknown. */
export async function terminalFetch(path: string, init: RequestInit): Promise<Response> {
  if (typeof window === "undefined" || !knownPath(path) || init.method !== "POST" || init.body != null ||
      (init.credentials !== undefined && init.credentials !== "omit")) throw new Error("denied");
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    if (!allowed.has(key) || value.length > 8192 || /[^ -~]/.test(value)) throw new Error("denied");
    headers[key] = value;
  });
  const { signal, keepalive } = init;
  signal?.throwIfAborted();
  const { protocol, hostname, port } = window.location;
  const http = protocol === "http:" || protocol === "https:";
  const packaged = !port && ((protocol === "tauri:" && hostname === "localhost") ||
    (http && hostname === "tauri.localhost"));
  if (packaged || (http && hostname === "127.0.0.1" && port === "1420" && isTauri())) {
    if (!isTauri()) throw new Error("unavailable");
    return nativePost(path, headers, signal);
  }
  if (!http || !["127.0.0.1", "localhost", "[::1]"].includes(hostname)) throw new Error("denied");
  return window.fetch(path, {
    method: "POST", mode: "same-origin", redirect: "error", cache: "no-store",
    credentials: "omit", headers, signal, keepalive,
  });
}
