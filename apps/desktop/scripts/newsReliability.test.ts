import assert from "node:assert/strict";
import { test } from "node:test";
import { newsReliability, type ReliabilityObservation } from "../src/lib/newsReliability.ts";

const horizon = 15;
const duration = horizon * 60_000;
const start = Date.UTC(2026, 1, 2);
const time = (i: number) => start + i * 2 * duration;
function windows(n = 80): ReliabilityObservation[] {
  // Balanced groups. Withhold all test outcomes until the end to make the
  // exact three scores calculable from a single set of 40 known results.
  return Array.from({ length: n }, (_, i) => ({
    observedAt: time(i), resolvedAt: i < 40 ? time(i) + duration : time(n),
    confirmed: i % 2 === 1, before: i % 4 < 2 ? 0.2 : 0.5,
    move: i % 2 === 1 ? -0.5 : 0.4999,
  }));
}
function ready(rows: ReliabilityObservation[]) {
  const report = newsReliability(rows, horizon);
  assert.equal(report.status, "ready");
  return report;
}
function close(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-12, String(a) + " ≠ " + b);
}

test("historical Brier comparisons share balanced, strictly prior, smoothed frequencies", () => {
  const report = ready(windows());
  assert.equal(report.split.at, time(40));
  assert.deepEqual(report.training, { n: 40, one: 20, multiple: 20, small: 20, large: 20 });
  const { all, one, multiple } = report.samples;
  assert.ok(one && multiple);
  assert.deepEqual(report.counts, { all: 40, one: 20, multiple: 20 });
  assert.equal(all.rate, 0.5);
  assert.equal(all.hits, 20);
  assert.equal(one.rate, 0);
  assert.equal(multiple.rate, 1);
  close(one.scores.feed.mean, 1 / 22);
  close(multiple.scores.feed.mean, 21 / 22);
  close(all.scores.feed.brier, 1 / 22 ** 2);
  close(all.scores.overall.brier, 0.25);
  close(all.scores.price.brier, 0.25);
  assert.ok(all.low > 0.351 && all.low < 0.353);
  close(all.high, 1 - all.low);
  close(one.low, 0);
  close(multiple.high, 1);
});

test("a late or same-time result never trains an earlier comparison, even if it sorts first", () => {
  const rows = windows(60);
  rows[40].resolvedAt = time(41);
  // Tests 40 and 41 can see only the warm-up. The other 18 know
  // the first test outcome, even though all later ones remain delayed.
  close(ready(rows).samples.all.scores.overall.mean, (2 * 0.5 + 18 * 21 / 43) / 20);
  rows[40].move = 2;
  close(ready(rows).samples.all.scores.overall.mean, (2 * 0.5 + 18 * 22 / 43) / 20);
  rows[40].resolvedAt = time(60);
  rows[45].resolvedAt = time(46) - 1;
  close(ready(rows).samples.all.scores.overall.mean, (6 * 0.5 + 14 * 22 / 43) / 20);
  const reverse = [...rows].reverse();
  assert.deepEqual(ready(reverse), ready(rows));
  assert.equal(reverse[0].observedAt, time(59));
});

test("a delayed historical label postpones the split and an entirely backfilled file never qualifies", () => {
  const rows = windows();
  rows[0].resolvedAt = time(40);
  assert.equal(ready(rows).split.at, time(41));
  for (const row of rows) row.resolvedAt = time(80);
  const report = newsReliability(rows, horizon);
  assert.equal(report.status, "insufficient");
  assert.equal(report.training.n, 0);
  assert.equal(report.counts.all, 0);
  assert.ok(!("samples" in report));
});

test("signed percent returns use an inclusive cutoff in each direction for the price comparison", () => {
  const rows = windows();
  for (const [i, row] of rows.entries()) {
    row.move = i % 4 < 2 ? -0.499999999 : (1.005 - 1) * 100;
    row.before = i % 4 < 2 ? 0 : -0.5;
  }
  const { scores, hits } = ready(rows).samples.all;
  assert.equal(hits, 20);
  close(scores.price.brier, 1 / 22 ** 2);
  close(scores.feed.brier, 0.25);
});

test("unpaired and too-close events cannot enter any method, even as warm-up", () => {
  const rows = windows();
  const report = ready([
    { ...rows[1], observedAt: time(0) - 1, before: undefined },
    ...rows,
    { ...rows[1], observedAt: time(0) + 1 },
  ]);
  assert.equal(report.missing, 1);
  assert.equal(report.overlap, 1);
  assert.equal(report.matched, 80);
  assert.deepEqual(report.samples, ready(rows).samples);
  const unpaired = newsReliability(rows.map(row => ({ ...row, before: undefined })), horizon);
  assert.equal(unpaired.status, "insufficient");
  assert.equal(unpaired.missing, rows.length);
  assert.equal(unpaired.matched, 0);
});

test("withhold thin training groups, thin tests and underrepresented test subsets", () => {
  for (const rows of [
    [], windows(59), windows().map(row => ({ ...row, confirmed: true })),
    windows().map(row => ({ ...row, before: 0 })),
  ]) {
    const report = newsReliability(rows, horizon);
    assert.equal(report.status, "insufficient");
    assert.ok(!("samples" in report));
  }
  const report = ready(windows(60));
  assert.equal(report.samples.all.n, 20);
  assert.equal(report.samples.multiple, null);
  assert.equal(report.samples.one, null);
});

test("reject malformed times, invalid returns, duplicate events and ambiguous history", () => {
  const rows = windows();
  for (const bad of [
    { observedAt: 0 }, { resolvedAt: time(0) + duration - 1 }, { move: NaN },
    { before: Infinity }, { move: -101 }, { confirmed: 1 }, { observedAt: 1.5 },
  ]) {
    const first = { ...rows[0], ...bad } as ReliabilityObservation;
    assert.equal(newsReliability([first, ...rows.slice(1)], horizon).status, "invalid");
  }
  assert.equal(newsReliability([...rows, rows[0]], horizon).status, "invalid");
  for (const bad of [0, 1.5, NaN, Infinity, -1]) assert.equal(newsReliability(rows, bad).status, "invalid");
});
