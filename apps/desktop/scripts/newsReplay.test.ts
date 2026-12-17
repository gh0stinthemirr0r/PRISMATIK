import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { replayFile } from "../src/lib/newsReplay.ts";
import { emptyStudy, summarize, type Study } from "../src/lib/newsStudy.ts";

const minute = 60_000, hour = 60 * minute;
const first = Date.parse("2026-08-03T12:00:00Z");
const cutoff = first + 100 * hour;
const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const replay = (rows: unknown, now = cutoff) => replayFile(bytes(JSON.stringify(rows)), now);
const tick = (observedAt: number, price = 20_020) => ({ source: "kraken", observedAt, price });
const news = (bin = first, value = 10) => ({
  source: "gdelt", observedAt: bin + 16 * minute, asOf: new Date(bin).toISOString().slice(0, 19) + "Z",
  value, coverage: { total: 500, priorHits: 10, priorTotal: 1000, bins: 8, minutes: 15 },
});
const start = news().observedAt + 1000;
const due = start + hour;

test("walks recorded observations in order and binds provenance to the original file bytes", async () => {
  const rows = [tick(start - 1100), news(), tick(start), news(first + 30 * minute, 0),
    tick(due - 1, 19_000), tick(due, 20_120.1)];
  const text = JSON.stringify(rows, null, 2) + "\r\n";
  const hash = createHash("sha256").update(text).digest("hex");
  const output = await replayFile(bytes(text), due);
  assert.equal(output.hash, hash);
  assert.equal(output.rows, rows.length);
  assert.notEqual((await replay(rows)).hash, hash);
  const { study } = output;
  assert.equal(study.results.length, 1);
  const result = study.results[0];
  assert.equal(result.hash, hash);
  assert.deepEqual(result.start, { at: start, price: 20_020, hash });
  assert.deepEqual(result.end, { at: due, price: 20_120.1, hash });
  assert.equal(result.observed, news().observedAt);
  assert.equal(result.ratio, 2);
  assert.equal(result.bin, first);
  assert.equal(result.elevated, true);
  assert.equal(result.hit, true);
  assert.equal(result.forecast, null);
  assert.equal(study.pending, undefined);
  assert.deepEqual(await replayFile(bytes(text), cutoff), output);
});

test("shares live decimal boundary handling without rounding near misses up", async () => {
  for (const [price, hit] of [[20_120.1, true], [19_919.9, true], [20_120, false], [19_920, false]] as const) {
    const { study } = await replay([news(), tick(start), tick(due, price)]);
    assert.equal(study.results[0].hit, hit, String(price));
  }
});

test("does not start from future information, weak coverage or a superseded or stale signal", async () => {
  const weak = { ...news(), coverage: { ...news().coverage, bins: 7 } };
  const superseded = { ...weak, observedAt: start };
  for (const rows of [
    [tick(start - 1001), news()], [news(), tick(news().observedAt + 20 * minute)],
    [weak, tick(start)], [news(), superseded, tick(start + 1)],
  ]) assert.deepEqual((await replay(rows)).study, emptyStudy());
});

test("preserves unlabeled trials and distinguishes late ticks from the last eligible label", async () => {
  const prefix = [news(), tick(start), tick(due - 1, 19_000)];
  const pending = (await replay(prefix)).study;
  assert.equal(pending.pending?.due, due);
  assert.equal(pending.results.length, 0);
  assert.equal(pending.missed, 0);
  const eligible = (await replay([...prefix, tick(due + minute)])).study;
  assert.equal(eligible.results.length, 1);
  assert.equal(eligible.results[0].hit, false);
  const late = (await replay([...prefix, tick(due + minute + 1), tick(due + 2 * minute)])).study;
  assert.equal(late.missed, 1);
  assert.equal(late.results.length, 0);
  assert.equal(late.pending, undefined);
});

test("freezes the first forecast before its label and scores only genuinely prospective predictions", async () => {
  const rows: Array<ReturnType<typeof tick> | ReturnType<typeof news>> = [];
  for (let i = 0; i < 40; i++) {
    const offset = i * 2 * hour;
    const hit = i < 4 || (i >= 20 && i < 35);
    rows.push(news(first + offset, i < 20 ? 5 : 10), tick(start + offset), tick(due + offset, hit ? 20_200 : 20_020));
  }
  const warmup = (await replay(rows)).study;
  assert.equal(summarize(warmup).scored, 0);
  rows.push(news(first + 80 * hour, 5), tick(start + 80 * hour));
  const pending = (await replay(rows)).study.pending;
  assert.deepEqual(pending?.forecast, { conditional: 5 / 22, unconditional: 20 / 42 });
  for (const [price, outcome] of [[20_020, 0], [20_200, 1]]) {
    const labeled: Study = (await replay([...rows, tick(due + 80 * hour, price)])).study;
    assert.deepEqual(labeled.results.at(-1)?.forecast, pending?.forecast);
    const report = summarize(labeled);
    assert.equal(report.scored, 1);
    assert.deepEqual(report.scores, { conditional: (outcome - 5 / 22) ** 2, unconditional: (outcome - 20 / 42) ** 2 });
  }
});

test("requires a strictly increasing global observation clock with no future records", async () => {
  for (const t of [0, -1, start + .5, Number.MAX_SAFE_INTEGER, cutoff + 1]) await assert.rejects(replay([tick(t)]));
  for (const now of [0, NaN, Infinity, cutoff + .1]) await assert.rejects(replay([tick(start)], now));
  await assert.rejects(replay([news(), tick(news().observedAt)]));
  await assert.rejects(replay([tick(start), news()]));
  await assert.rejects(replay([news(), tick(start), tick(due)], due - 1));
  await assert.rejects(replay([news(), tick(start), tick(due), news(first + 2 * hour)], due));
  assert.equal((await replay([tick(start)], start)).rows, 1);
});

test("rejects noncanonical rows, credentials, extra fields, invalid coverage and ambiguous duplicate keys", async () => {
  const r = news();
  for (const row of [
    null, "kraken", [], {}, { ...tick(start), source: "coinbase" }, { ...tick(start), price: "1" },
    { ...tick(start), observedAt: String(start) }, { ...tick(start), price: undefined },
    tick(start, 0), tick(start, -1), { ...tick(start), close: 123 },
    { ...r, value: 501 }, { ...r, asOf: "2026-08-03T12:00:00.000Z" },
    { ...r, observedAt: first + 15 * minute - 1 }, { ...r, asOf: "2026-08-03T12:00:01Z" },
    { ...r, coverage: null }, { ...r, coverage: undefined }, { ...r, coverage: { ...r.coverage, total: 0 } },
    { ...r, coverage: { ...r.coverage, minutes: 30 } }, { ...r, coverage: { ...r.coverage, extra: true } },
    { ...r, hash: "b".repeat(64) }, { ...r, apiKey: "sensitive-input" },
  ]) await assert.rejects(replay([row]), e => e instanceof Error && !e.message.includes("sensitive-input"));
  const ticker = JSON.stringify([tick(start)]);
  await assert.rejects(replayFile(bytes(ticker.replace('"price":', '"price":1,"price":')), cutoff), /Duplicate/);
  await assert.rejects(replayFile(bytes(ticker.replace("20020", "1e500")), cutoff));
  const duplicate = JSON.stringify([r]).replace('"bins":', '"\\u0062ins":2,"bins":');
  await assert.rejects(replayFile(bytes(duplicate), cutoff), /Duplicate/);
});

test("enforces UTF-8, byte and row limits including the exact upper boundaries", async () => {
  for (const value of [null, [], {}, false]) await assert.rejects(replay(value));
  await assert.rejects(replayFile(new ArrayBuffer(0), cutoff));
  await assert.rejects(replayFile(new Uint8Array([91, 0xff, 93]).buffer, cutoff), /UTF-8/);
  await assert.rejects(replayFile(bytes("[broken"), cutoff), /UTF-8/);
  const rows = Array.from({ length: 10_000 }, (_, i) => tick(first + i));
  assert.equal((await replay(rows)).rows, 10_000);
  await assert.rejects(replay([...rows, tick(first + 10_000)]), /10,000/);
  const padded = JSON.stringify([tick(first)]).padEnd(2 * 1024 * 1024);
  assert.equal((await replayFile(bytes(padded), cutoff)).rows, 1);
  await assert.rejects(replayFile(bytes(padded + " "), cutoff), /2 MiB/);
});

