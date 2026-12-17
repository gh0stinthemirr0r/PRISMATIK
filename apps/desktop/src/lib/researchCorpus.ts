import { maxFileBytes, parseResearch, type ResearchMode, type ResearchRow } from "./research.ts";

// A bounded local inspection session, independent of the provider observation
// store. Digest equality identifies imported bytes, never provider authenticity.
export const maxFiles = 16;
const maxRows = 20_000;
const day = 86_400_000;
export type Horizon = 30 | 90 | 360;
export type ObservedRow = Readonly<ResearchRow & { observed: number; hash: string }>;
export interface Corpus {
  readonly mode: ResearchMode;
  readonly files: readonly { hash: string; count: number }[];
  readonly rows: readonly ObservedRow[];
}

export function emptyCorpus(mode: ResearchMode): Corpus {
  return { mode, files: [], rows: [] };
}

/** A failed batch never modifies the current session. Names and raw files are
 * not retained. Arrival order is independent of the user's file selection. */
export async function appendCorpus(current: Corpus, buffers: readonly ArrayBuffer[]) {
  if (!buffers.length || buffers.length > maxFiles) throw new Error("Choose 1–16 files at a time.");
  if (!globalThis.crypto?.subtle) throw new Error("SHA-256 requires a secure local or HTTPS context.");
  const files = [...current.files];
  const rows = [...current.rows];
  const seen = new Set(files.map(file => file.hash));
  let duplicates = 0;
  for (const [i, bytes] of buffers.entries()) {
    const label = "File " + (i + 1) + " · ";
    if (bytes.byteLength > maxFileBytes) throw new Error(label + "Choose files up to 2 MiB each.");
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (seen.has(hash)) { duplicates++; continue; }
    if (files.length >= maxFiles) throw new Error("This session supports up to 16 distinct files.");
    let input: ResearchRow[];
    try {
      input = parseResearch(new TextDecoder("utf-8", { fatal: true }).decode(bytes), current.mode);
    } catch (error) {
      throw new Error(label + (error instanceof Error ? error.message : "Check the JSON format."));
    }
    if (rows.length + input.length > maxRows) throw new Error("This session supports up to 20,000 rows.");
    for (const row of input) {
      if (row.observed === null) {
        throw new Error(label + "Row " + row.row + " needs observedAt. Use Inspect file for reconstructed history.");
      }
      rows.push({ ...row, observed: row.observed, hash });
    }
    files.push({ hash, count: input.length });
    seen.add(hash);
  }
  rows.sort((a, b) => a.observed - b.observed || a.published - b.published ||
    compare(a.group, b.group) || compare(a.hash, b.hash));
  const corpus: Corpus = { mode: current.mode, files, rows };
  return { corpus, duplicates };
}

function compare(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }

// Exact numeric equality, including signed zero and SEC decimals beyond 2^53.
function decimal(value: string | null) {
  if (value === null) return null;
  const [integer, fraction = ""] = value.split(".");
  return BigInt(integer + fraction.padEnd(16, "0"));
}

type Kind = "First" | "Revised" | "Withdrawn" | "Restored" | "Unchanged" | "Backfill";
type Event = { row: ObservedRow; kind: Kind; before?: ObservedRow };
type Conflict = { first: ObservedRow; other: ObservedRow; reason: string };

/** Resolve identities strictly *after* the cutoff filter. A contradiction
 * found tomorrow must never suppress yesterday's observed chronology. */
export function analyzeCorpus(corpus: Corpus, cutoff: number, horizon: Horizon = 30, search = "") {
  const visible = corpus.rows.filter(row => Number.isSafeInteger(cutoff) && row.observed <= cutoff);
  const releases = new Map<string, ObservedRow>();
  const filings = new Map<string, ObservedRow>();
  const conflicts = new Map<string, Conflict>();
  let repeated = 0;
  for (const row of visible) {
    const version = JSON.stringify([row.group, row.published]);
    const first = releases.get(version);
    if (!first) releases.set(version, row);
    else if (decimal(first.value) !== decimal(row.value) || first.accession !== row.accession ||
        first.symbol !== row.symbol || (first.publishedAt.length === 10) !== (row.publishedAt.length === 10)) {
      if (!conflicts.has(row.group)) conflicts.set(row.group, { first, other: row, reason: "Conflicting release" });
    } else repeated++;
    if (row.accession) {
      const id = JSON.stringify([row.group, row.accession]);
      const fact = filings.get(id);
      if (!fact) filings.set(id, row);
      else if (row.published !== fact.published && !conflicts.has(row.group)) {
        conflicts.set(row.group, { first: fact, other: row, reason: "Inconsistent accession date" });
      }
    }
  }
  const query = search.trim().toLowerCase();
  const latest = new Map<string, ObservedRow>();
  const events: Event[] = [];
  const sources = new Set<string>();
  const since = cutoff - horizon * day;
  const bucket = horizon * day / 30;
  const bins = Array.from({length: 30}, (_, i) => ({ end: since + (i + 1) * bucket, count: 0 }));
  let attention = 0, revisions = 0;
  for (const row of releases.values()) {
    if (conflicts.has(row.group)) continue;
    const before = latest.get(row.group);
    const kind: Kind = !before ? "First" : row.published < before.published ? "Backfill"
      : decimal(row.value) === decimal(before.value) ? "Unchanged"
      : row.value === null ? "Withdrawn" : before.value === null ? "Restored" : "Revised";
    if (kind !== "Backfill") latest.set(row.group, row);
    // Search scopes the display and indicators, never the integrity checks
    // or the earlier value used to decide whether a revision occurred.
    if (query && ![row.source, row.series, row.symbol, row.cik, row.unit, row.period]
      .join(" ").toLowerCase().includes(query)) continue;
    events.push({ row, kind, before });
    if (row.observed <= since) continue;
    attention++;
    sources.add(row.cik || row.source);
    if (kind === "Revised" || kind === "Withdrawn" || kind === "Restored") revisions++;
    bins[Math.ceil((row.observed - since) / bucket) - 1].count++;
  }
  const last = events.at(-1)?.row.observed;
  return {
    events, attention, revisions, diffusion: sources.size, bins,
    silence: last === undefined ? null : cutoff - last,
    conflicts: [...conflicts.values()], repeated, visible: visible.length,
    first: visible[0]?.observed, last: visible.at(-1)?.observed,
  };
}
