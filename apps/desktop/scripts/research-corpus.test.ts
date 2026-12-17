import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { analyzeCorpus, appendCorpus, emptyCorpus, type Corpus } from "../src/lib/researchCorpus.ts";
import { maxFileBytes } from "../src/lib/research.ts";

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const file = (...rows: unknown[]) => bytes(JSON.stringify(rows));
const first = {
  source: "ECB", series: "TEST", period: "2026-01-01", unit: "index", value: "100.0",
  publishedAt: "2026-02-01", observedAt: "2026-02-01T12:00:00Z",
};
const revised = { ...first, value: "101", publishedAt: "2026-02-03", observedAt: "2026-02-03T12:00:00Z" };
const fact = {
  ...first, source: "SEC", series: "us-gaap:Assets", symbol: "TEST", periodStart: null,
  cik: "7", accession: "0000000007-26-000001", unit: "USD", value: "9007199254740993.005",
};
const now = Date.parse(revised.observedAt);
const day = 86_400_000;
const load = async (...buffers: ArrayBuffer[]) => (await appendCorpus(emptyCorpus("macro"), buffers)).corpus;

test("deduplicates exact bytes and repeated versions without mutating earlier imports", async () => {
  const a = file(first);
  const before = await load(a);
  const expected = structuredClone(before);
  assert.equal(before.files[0].hash, createHash("sha256").update(new Uint8Array(a)).digest("hex"));
  const { corpus, duplicates } = await appendCorpus(before, [
    a, file(revised), file(revised), bytes(JSON.stringify([first], null, 2)),
    file({ ...first, value: "0100.000", observedAt: revised.observedAt }),
  ]);
  assert.deepEqual(expected, before);
  assert.equal(duplicates, 2);
  assert.equal(corpus.files.length, 4);
  const report = analyzeCorpus(corpus, now);
  assert.equal(report.repeated, 2);
  assert.equal(report.conflicts.length, 0);
  assert.equal(report.visible, 4);
  assert.equal(report.attention, 2);
  assert.equal(report.revisions, 1);
  assert.equal(report.diffusion, 1);
  assert.equal(report.events[0].row.observed, Date.parse(first.observedAt));
});

test("filters before resolving conflicts, including a conflict revealed by a later import", async () => {
  const before = await load(file(first, revised));
  const conflict = file({ ...first, value: "999", observedAt: "2026-02-05T12:00:00Z" });
  const { corpus } = await appendCorpus(before, [conflict, file({ ...first, series: "OTHER", observedAt: "2026-02-06T12:00:00Z" })]);
  for (let offset = -80; offset < 48; offset++) {
    const at = now + offset * 3_600_000;
    assert.deepEqual(analyzeCorpus(corpus, at), analyzeCorpus(before, at));
  }
  const after = analyzeCorpus(corpus, now + 3 * day);
  assert.equal(after.conflicts.length, 1);
  assert.equal(after.conflicts[0].first.value, "100.0");
  assert.equal(after.conflicts[0].other.value, "999");
  assert.deepEqual(after.events.map(event => event.row.series), ["OTHER"]);
  assert.equal(after.revisions, 0);
  assert.equal(analyzeCorpus(corpus, now + 3 * day, 30, "OTHER").conflicts.length, 1);
  assert.equal(analyzeCorpus(corpus, NaN).visible, 0);
});

test("orders by observation, keeps backfills separate, and handles withdrawal and restoration", async () => {
  const a = file({ ...first, observedAt: "2026-02-04T00:00:00Z" }, revised);
  const b = file(
    { ...first, publishedAt: "2026-02-05", observedAt: "2026-02-05T12:00:00Z", value: "101.00" },
    { ...first, publishedAt: "2026-02-06", observedAt: "2026-02-06T12:00:00Z", value: null },
    { ...first, publishedAt: "2026-02-07", observedAt: "2026-02-07T12:00:00Z" },
  );
  const report = analyzeCorpus(await load(a, b), now + 4 * day);
  assert.deepEqual(report, analyzeCorpus(await load(b, a), now + 4 * day));
  assert.deepEqual(report.events.map(row => row.kind), ["First", "Backfill", "Unchanged", "Withdrawn", "Restored"]);
  assert.equal(report.events[2].before?.value, revised.value);
  assert.equal(report.revisions, 2);
});

test("uses rolling (start, cutoff] bins, distinct sources and silence since the latest first sighting", async () => {
  const corpus = await load(file(first, revised, { ...revised, source: "FRED" }));
  for (const horizon of [30, 90, 360] as const) {
    const at = Date.parse(first.observedAt) + horizon * day;
    const report = analyzeCorpus(corpus, at, horizon);
    assert.equal(report.attention, 2);
    assert.equal(report.diffusion, 2);
    assert.equal(report.revisions, 1);
    assert.equal(report.bins.reduce((n, bin) => n + bin.count, 0), 2);
    assert.equal(report.bins.at(-1)?.end, at);
    assert.equal(report.silence, (horizon - 2) * day);
    assert.equal(analyzeCorpus(corpus, at - 1, horizon).attention, 3);
    assert.equal(analyzeCorpus(corpus, at, horizon, "Fred").diffusion, 1);
    assert.equal(analyzeCorpus(corpus, at, horizon, "NONE").silence, null);
  }
});

test("preserves precise SEC facts and CIK identities, quarantines reused accessions", async () => {
  const correction = { ...fact, publishedAt: revised.publishedAt, observedAt: revised.observedAt,
    accession: "0000000007-26-000002", value: "9007199254740993.004" };
  const { corpus } = await appendCorpus(emptyCorpus("filings"), [
    file(fact, { ...fact, cik: "8", accession: "0000000008-26-000001" }), file(correction),
  ]);
  const report = analyzeCorpus(corpus, now);
  assert.equal(report.diffusion, 2);
  assert.equal(report.revisions, 1);
  const updated = await appendCorpus(corpus, [file({ ...correction, publishedAt: "2026-02-02" })]);
  const audit = analyzeCorpus(updated.corpus, now);
  assert.equal(audit.conflicts[0].reason, "Inconsistent accession date");
  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0].row.cik, "0000000008");
});

test("a bad or oversized batch never changes the session or invents an observation", async () => {
  const previous = await load(file(first));
  for (const bad of [
    file({ ...revised, observedAt: null }), file(fact), file(first, first), bytes("invalid"),
    new Uint8Array([255]).buffer, new ArrayBuffer(maxFileBytes + 1),
  ]) {
    await assert.rejects(appendCorpus(previous, [file(revised), bad]), /File 2/);
    assert.equal(previous.rows.length, 1);
  }
  await assert.rejects(appendCorpus(previous, Array.from({length: 16}, (_, i) => file({ ...revised, value: String(i) }))), /16/);
  const full: Corpus = { ...previous, rows: Array(20_000).fill(previous.rows[0]) };
  await assert.rejects(appendCorpus(full, [file(revised)]), /20,000/);
  assert.deepEqual(emptyCorpus("macro").rows, []);
});
