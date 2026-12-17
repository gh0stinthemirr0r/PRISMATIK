import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Bar } from "../src/lib/markets.ts";
import { buildSurface, type Metric } from "../src/lib/surface.ts";

const metrics: Metric[] = ["Return", "Volume", "Range"];
const start = Date.parse("2026-08-04T14:00:00Z") / 1000;

function history(count: number, minutes = 5): Bar[] {
  return Array.from({ length: count }, (_, i) => ({
    time: start + i * minutes * 60, open: 100 + i, high: 102 + i,
    low: 99 + i, close: 101 + i, volume: i * 10,
  }));
}

describe("buildSurface", () => {
  it("uses observed bars for the time axis, reserving enough lookback at either size limit", () => {
    for (let n = 0; n < 4; n++) assert.equal(buildSurface(history(n), "Return", 5), null);
    for (const [n, rows, cols] of [[4, 2, 2], [9, 4, 5], [50, 24, 26], [240, 24, 96]]) {
      const data = history(n);
      const surface = buildSurface(data, "Return", 5);
      assert.ok(surface);
      assert.deepEqual([surface.rows, surface.cols], [rows, cols]);
      assert.equal(surface.values.length, rows * cols);
      assert.deepEqual(surface.bars, data.slice(-cols));
      assert.deepEqual(surface.breaks, []);
    }
  });

  it("computes percent returns, mean volume and high/low ranges by trailing depth", () => {
    const data = history(4);
    for (const [i, close, low, high, volume] of [
      [0, 100, 100, 100, 2], [1, 80, 80, 100, 4], [2, 100, 100, 120, 8], [3, 60, 50, 75, 16],
    ]) {
      data[i] = { time: data[i].time, open: close, close, low, high, volume };
    }
    // Consecutive columns end at bars 2 and 3. The second row spans two bars.
    const expected = { Return: [25, -40, 0, -25], Volume: [8, 16, 6, 12], Range: [20, 50, 50, 140] };
    for (const metric of metrics) {
      const surface = buildSurface(data, metric, 5);
      assert.ok(surface);
      assert.equal(surface.metric, metric);
      const values = expected[metric];
      values.forEach((v, i) => assert.ok(Math.abs(surface.values[i] - v) < 1e-10, metric));
      assert.ok(Math.abs(surface.min - Math.min(...values)) < 1e-10);
      assert.ok(Math.abs(surface.max - Math.max(...values)) < 1e-10);
    }
  });

  it("marks the first visible column after each gap without filling missing bars", () => {
    for (const interval of [1, 5, 15, 60]) {
      const data = history(10, interval);
      for (const gap of [2, 6, 9]) {
        for (const bar of data.slice(gap)) bar.time += 86_400;
      }
      const surface = buildSurface(data, "Volume", interval);
      assert.ok(surface);
      assert.deepEqual(surface.bars, data.slice(5));
      assert.deepEqual(surface.breaks, [1, 4]);
      assert.deepEqual(surface.values.slice(5, 10), [45, 55, 65, 75, 85]);
    }
  });

  it("keeps overlapping observations identical when later bars move or resize the grid", () => {
    for (const metric of metrics) {
      for (const [cutoff, count] of [[8, 12], [135, 150]]) {
        const data = history(count);
        const early = buildSurface(data.slice(0, cutoff), metric, 5)!;
        const later = buildSurface(data, metric, 5)!;
        let overlap = 0;
        early.bars.forEach(({ time }, i) => {
          const j = later.bars.findIndex((bar) => bar.time === time);
          if (j < 0) return;
          overlap++;
          for (let row = 0; row < early.rows; row++) {
            assert.equal(later.values[row * later.cols + j], early.values[row * early.cols + i], metric);
          }
        });
        assert.ok(overlap > 0);
      }
    }
  });

  it("keeps a flat price and zero volume at exactly zero", () => {
    const data = history(6).map(({ time }) => ({ time, open: 10, high: 10, low: 10, close: 10, volume: 0 }));
    for (const metric of metrics) {
      const surface = buildSurface(data, metric, 5);
      assert.ok(surface);
      assert.deepEqual([surface.min, surface.max], [0, 0]);
      assert.deepEqual(surface.values, Array(9).fill(0));
    }
  });

  it("rejects invalid intervals, duplicate, reversed and overlapping timestamps", () => {
    for (const interval of [0, -1, 0.5, NaN, Infinity]) {
      assert.equal(buildSurface(history(6), "Return", interval), null);
    }
    for (const gap of [0, -300, 240, NaN, Infinity]) {
      const data = history(6);
      data[4].time = data[3].time + gap;
      assert.equal(buildSurface(data, "Return", 5), null);
    }
  });

  it("rejects malformed bars even outside the selected metric and catches arithmetic overflow", () => {
    for (const invalid of [
      { open: NaN }, { high: Infinity }, { low: 0 }, { close: -Infinity }, { close: 999 },
      { high: 1 }, { volume: -1 }, { volume: NaN },
    ]) {
      for (const index of [0, 4]) {
        const data = history(6);
        Object.assign(data[index], invalid);
        for (const metric of metrics) assert.equal(buildSurface(data, metric, 5), null);
      }
    }
    const huge = history(4).map((bar) => ({ ...bar, volume: Number.MAX_VALUE }));
    assert.equal(buildSurface(huge, "Volume", 5), null);
  });
});
