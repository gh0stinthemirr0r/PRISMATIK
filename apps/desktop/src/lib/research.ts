/** Read-only inspection of normalized local exports. Never used as ingestion evidence. */
export type ResearchMode = "macro" | "filings";
export type Basis = "observed" | "reconstructed";
export const maxFileBytes = 2 * 1024 * 1024;
export const maxRows = 5000;
export const fields = ["source", "series", "unit", "period", "publishedAt", "value"];
export const filingFields = ["symbol", "cik", "accession", "periodStart"];

export interface ResearchRow {
  row: number;
  group: string;
  source: string;
  series: string;
  period: string;
  periodStart: string | null;
  unit: string;
  value: string | null;
  publishedAt: string;
  published: number;
  observed: number | null;
  symbol: string;
  cik: string;
  accession: string;
}

const day = /^\d{4}-\d{2}-\d{2}$/;
const instant = /^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const decimal = /^-?\d{1,32}(\.\d{1,16})?$/;

function validDay(value: string): boolean {
  const ms = Date.parse(value);
  return day.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Interpret a timezone-free picker value as UTC. An invalid cutoff shows nothing. */
export function utcCutoff(input: string): number {
  const full = input.length === 16 ? input + ":00Z" : input + "Z";
  return instant.test(full) && validDay(full.slice(0, 10)) ? Date.parse(full) : NaN;
}

/** EDGAR's archive index URL contains only validated digits and hyphens from the file. */
export function filingLink(cik: string, accession: string): string | null {
  if (!/^\d{1,10}$/.test(cik) || !Number(cik) || !/^\d{10}-\d{2}-\d{6}$/.test(accession)) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}-index.htm`;
}

export function parseResearch(text: string, mode: ResearchMode): ResearchRow[] {
  if (text.length > maxFileBytes) throw new Error("Choose a JSON file up to 2 MiB.");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("Use a valid JSON array of records."); }
  if (!Array.isArray(raw) || !raw.length || raw.length > maxRows) {
    throw new Error("Include between 1 and 5,000 records in one JSON array.");
  }
  const filings = mode === "filings";
  const allowed = new Set([...fields, "observedAt", ...(filings ? filingFields : [])]);
  const seen = new Set<string>();
  return raw.map((record: unknown, index) => {
    const row = index + 1;
    const fail = (message: string): never => { throw new Error(`Row ${row} · ${message}`); };
    if (!record || typeof record !== "object" || Array.isArray(record) ||
        Object.keys(record).some(key => !allowed.has(key))) {
      return fail("Check the field names against the file format.");
    }
    const input = record as Record<string, unknown>;
    const get = (key: string, pattern: RegExp): string => {
      const value = input[key];
      return typeof value === "string" && pattern.test(value) ? value : fail("Check " + key + ".");
    };
    const source = get("source", filings ? /^SEC$/ : /^(FRED|ALFRED|ECB)$/);
    const series = get("series", identifier);
    const unit = get("unit", /^[A-Za-z0-9%][A-Za-z0-9% ._/-]{0,39}$/);
    const period = get("period", day);
    const value = input.value === null && source === "ECB" ? null : get("value", decimal);
    const publishedAt = get("publishedAt", /^.{10,24}$/);
    const dateOnly = day.test(publishedAt);
    if (!validDay(period) || !validDay(publishedAt.slice(0, 10)) ||
        (!dateOnly && !instant.test(publishedAt)) || period > publishedAt.slice(0, 10)) {
      return fail("Check the period and publication date.");
    }
    // Date-only releases enter reconstructed history at the end of the UTC day.
    const published = Date.parse(dateOnly ? publishedAt + "T23:59:59.999Z" : publishedAt);
    const observation = input.observedAt == null ? null : get("observedAt", instant);
    const observed = observation === null ? null : Date.parse(observation);
    if (observation && (!validDay(observation.slice(0, 10)) || Date.parse(observation) < Date.parse(publishedAt))) {
      return fail("Observation must be a valid UTC time on or after publication.");
    }
    const symbol = filings ? get("symbol", /^[A-Z][A-Z0-9.-]{0,14}$/) : "";
    const cik = filings ? get("cik", /^\d{1,10}$/).padStart(10, "0") : "";
    const accession = filings ? get("accession", /^\d{10}-\d{2}-\d{6}$/) : "";
    const periodStart = filings && input.periodStart !== null ? get("periodStart", day) : null;
    if (filings && (!filingLink(cik, accession) || !series.includes(":") ||
        (periodStart && (!validDay(periodStart) || periodStart > period)))) {
      return fail("Check the issuer, accession, taxonomy and reporting period.");
    }
    // CIK identifies an issuer. Symbols can change between two filings.
    const group = JSON.stringify([source, cik, series, unit, periodStart, period]);
    const version = group + published;
    if (seen.has(version)) return fail("Ambiguous release. Provide one version per publication time.");
    seen.add(version);
    return { row, group, source, series, unit, period, periodStart, value,
      publishedAt, published, observed, symbol, cik, accession };
  });
}

/** Filter before grouping. A late retrieval of an old revision cannot replace a newer release. */
export function atCutoff(rows: ResearchRow[], basis: Basis, cutoff: number) {
  const groups = new Map<string, ResearchRow[]>();
  for (const row of rows) {
    const available = basis === "observed" ? row.observed : row.published;
    if (available === null || !(available <= cutoff)) continue;
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group)!.push(row);
  }
  return Array.from(groups.values(), versions => {
    versions.sort((a, b) => a.published - b.published);
    const first = versions[0];
    const last = versions[versions.length - 1];
    return { first, last, versions, delta: difference(last.value, first.value) };
  }).sort((a, b) => b.last.published - a.last.published || a.last.row - b.last.row);
}

/** Preserve exact decimal text, including SEC values above Number.MAX_SAFE_INTEGER. */
function difference(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  const scale = Math.max(a.split(".")[1]?.length ?? 0, b.split(".")[1]?.length ?? 0);
  const units = (v: string) => {
    const [integer, fraction = ""] = v.split(".");
    return BigInt(integer + fraction.padEnd(scale, "0"));
  };
  const change = units(a) - units(b);
  const sign = change < 0n ? "-" : change > 0n ? "+" : "";
  const digits = (change < 0n ? -change : change).toString().padStart(scale + 1, "0");
  return sign + (scale ? digits.slice(0, -scale) + "." + digits.slice(-scale) : digits);
}
