import assert from "node:assert/strict";
import test from "node:test";
import { atCutoff, filingLink, parseResearch, utcCutoff } from "../src/lib/research.ts";

const original = {
  source: "ALFRED", series: "TEST", unit: "index", period: "2025-12-31",
  publishedAt: "2026-01-01T00:00:00Z", observedAt: "2026-01-01T00:30:00Z", value: "12.1",
};
const revision = {
  ...original, publishedAt: "2026-01-02T00:00:00Z", observedAt: "2026-01-03T00:00:00Z", value: "12.43",
};
const fact = {
  ...original, source: "SEC", series: "us-gaap:Assets", unit: "USD", periodStart: null,
  value: "9007199254740993.50", symbol: "TEST", cik: "123", accession: "0000000123-26-000001",
};

test("10,000 UTC cutoffs keep retrieval and reconstructed release history separate", () => {
  const rows = parseResearch(JSON.stringify([revision, original]), "macro");
  const start = Date.parse(original.publishedAt);
  for (let i = 0; i < 10000; i++) {
    const time = start - 1000 + 20000 * i;
    for (const basis of ["observed", "reconstructed"] as const) {
      const visible = atCutoff(rows, basis, time);
      const expected = [original, revision].filter(row =>
        Date.parse(basis === "observed" ? row.observedAt : row.publishedAt) <= time);
      assert.equal(visible[0]?.last.value, expected.at(-1)?.value);
      assert.equal(visible[0]?.versions.length ?? 0, expected.length);
    }
  }
  assert.equal(atCutoff(rows, "observed", Date.parse(revision.observedAt))[0].delta, "+0.33");
  assert.deepEqual(atCutoff(rows, "observed", utcCutoff("")), []);
  assert.ok(Number.isNaN(utcCutoff("2026-02-29T12:00")));
  assert.equal(utcCutoff("2026-01-02T00:00"), Date.parse(revision.publishedAt));
});

test("date-only history enters at day end, never as a fabricated observation", () => {
  const rows = parseResearch(JSON.stringify([
    { ...original, source: "ECB", publishedAt: "2026-01-01", observedAt: null },
    { ...revision, source: "ECB", observedAt: null, value: null },
  ]), "macro");
  const cutoff = utcCutoff("2026-01-01T23:59:59.999");
  assert.deepEqual(atCutoff(rows, "observed", cutoff + 1), []);
  assert.deepEqual(atCutoff(rows, "reconstructed", cutoff - 1), []);
  assert.equal(atCutoff(rows, "reconstructed", cutoff)[0].last.value, "12.1");
  const removed = atCutoff(rows, "reconstructed", cutoff + 1)[0];
  assert.equal(removed.last.value, null);
  assert.equal(removed.delta, null);
});

test("SEC amendments keep exact values and remain separate by issuer, unit and period", () => {
  const corrected = { ...fact, publishedAt: revision.publishedAt, observedAt: revision.observedAt,
    value: "9007199254740993.49", accession: "0000000123-26-000002" };
  const rows = parseResearch(JSON.stringify([fact, corrected,
    { ...fact, cik: "456" }, { ...fact, unit: "EUR" }, { ...fact, periodStart: "2025-10-01" },
  ]), "filings");
  const groups = atCutoff(rows, "observed", Date.parse(revision.observedAt));
  assert.equal(groups.length, 4);
  assert.equal(groups[0].delta, "-0.01");
  assert.equal(groups[0].first.accession, fact.accession);
  assert.equal(filingLink(rows[0].cik, rows[0].accession),
    "https://www.sec.gov/Archives/edgar/data/123/0000000123-26-000001-index.htm");
  assert.equal(filingLink("123", "../"), null);
  assert.equal(filingLink("123#x", fact.accession), null);
});

test("ambiguous, invalid, mismatched and oversize exports fail as a unit", () => {
  for (const invalid of [
    original, { ...revision, value: 1.5 }, { ...revision, period: "2026-02-31" },
    { ...revision, observedAt: original.observedAt }, { ...revision, source: "unknown" },
    { ...revision, url: "https://invalid.example" }, fact,
  ]) {
    assert.throws(() => parseResearch(JSON.stringify([original, invalid]), "macro"), /Row 2/);
  }
  assert.throws(() => parseResearch("x".repeat(2 * 1024 * 1024 + 1), "macro"), /2 MiB/);
  assert.throws(() => parseResearch(JSON.stringify(Array(5001).fill(null)), "macro"), /5,000/);
});
