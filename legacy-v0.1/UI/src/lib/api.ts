// Prismatik API client, pinned to /api/v1 · Author: gh0stinthemirr0r · 0.1.0
// Timeouts on every request; job polling with a hard client-side deadline.
import type { RunResult, SessionStatus, StrategySpec } from './types';

declare global {
  interface Window {
    PRISMATIK?: { version: string };
  }
}

const API = '/api/v1';
const REQUEST_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 1_500;
const POLL_MAX_MS = 10 * 60 * 1000;

// Keep request shapes and response handling available for review. Do not
// contact a local service, attach authorization or dispatch session requests.
export async function archivedRequest(_path: string, _init?: RequestInit): Promise<Response> {
  throw new Error('Archived client disabled.');
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const resp = await archivedRequest(API + path, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers ?? {})
      }
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body);
      throw new Error(`${resp.status}: ${detail}`);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface RunRequest {
  symbol: string;
  granularity_s: number;
  days: number;
  initial_equity_usd: number;
  strategy: StrategySpec;
  folds: number;
}

export async function startJob(kind: 'backtest' | 'walkforward', req: RunRequest): Promise<string> {
  const { job_id } = await call<{ job_id: string }>(`/jobs/${kind}`, {
    method: 'POST',
    body: JSON.stringify(req)
  });
  return job_id;
}

export async function pollJob(jobId: string): Promise<RunResult> {
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > POLL_MAX_MS) throw new Error('job timed out client-side');
    const job = await call<{ status: string; result?: RunResult; error?: string }>(`/jobs/${jobId}`);
    if (job.status === 'done' && job.result) return job.result;
    if (job.status === 'error') throw new Error(job.error ?? 'job failed');
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

export interface SessionStartRequest {
  symbol: string;
  granularity_s: number;
  strategy: StrategySpec;
  initial_equity_usd: number;
  window_bars: number;
  execution: 'paper' | 'alpaca';
  live: boolean;
  live_confirm: string;
}

export async function startSession(req: SessionStartRequest): Promise<{ session_id: string; mode: string }> {
  return call('/sessions/start', { method: 'POST', body: JSON.stringify(req) });
}

export async function stopSession(id: string): Promise<void> {
  await call(`/sessions/${id}/stop`, { method: 'POST' });
}

export async function sessionStatus(id: string): Promise<SessionStatus> {
  return call(`/sessions/${id}`);
}

export function sessionSocket(_id: string): WebSocket {
  throw new Error('Archived streaming disabled.');
}

export const fmtPct = (x: number | null | undefined, dp = 2): string =>
  x == null || Number.isNaN(x) ? '—' : (x * 100).toFixed(dp) + '%';
export const fmtNum = (x: number | null | undefined, dp = 3): string =>
  x == null || Number.isNaN(x) ? '—' : x.toFixed(dp);
export const fmtUsd = (x: number | null | undefined): string =>
  x == null || Number.isNaN(x)
    ? '—'
    : x.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const signClass = (x: number): string => (x > 0 ? 'pos' : x < 0 ? 'neg' : '');

