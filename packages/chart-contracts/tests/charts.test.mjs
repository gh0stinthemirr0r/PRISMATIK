import assert from "node:assert/strict";
import test from "node:test";
import { LightWeightChartAdapter } from "../src/backend.ts";
import { CorrelationCartogramBuilder } from "../src/correlation.ts";
import { MultiScaleTrendDecomposer } from "../src/multiscale.ts";

test("chart commands reach the mounted renderer and release it once", async () => {
  const calls = [];
  const adapter = new LightWeightChartAdapter(() => ({
    setCandles: (rows) => calls.push(rows),
    applyTheme: (theme) => calls.push(theme),
    fitContent: () => calls.push("fit"),
    remove: () => calls.push("dispose"),
  }));
  const candles = [{ time: 1700000000, open: 1, low: 1, high: 2, close: 2 }];
  const theme = { background: "navy" };
  await assert.rejects(adapter.apply({ kind: "fitContent" }), /Mount/);
  await adapter.mount({});
  await adapter.apply({ kind: "setCandles", candles });
  await adapter.apply({ kind: "setTheme", theme });
  await adapter.apply({ kind: "fitContent" });
  await adapter.dispose();
  await adapter.dispose();
  assert.deepEqual(calls, [candles, theme, "fit", "dispose"]);
});

test("trailing windows stay finite at warm-up and ignore future bars", () => {
  const chart = new MultiScaleTrendDecomposer();
  assert.deepEqual(chart.movingAverage([1, 2, 3, 4], 3), [1, 1.5, 2, 3]);
  assert.throws(() => chart.movingAverage([1], 0), RangeError);
  const prices = [11, 12, 13, 14, 15, 16];
  assert.deepEqual(
    chart.seasonalComponent([...prices, 500], 3).slice(0, prices.length),
    chart.seasonalComponent(prices, 3),
  );
});

test("layout is repeatable and sized by assets when edges outnumber nodes", () => {
  const chart = new CorrelationCartogramBuilder();
  const edges = ["AB", "BC", "AC", "AD", "BD", "CD"].map(([asset1, asset2]) => ({
    asset1, asset2, pearson_correlation: 0.96, mutual_information: 0, edge_weight: 1,
  }));
  const layout = chart.computeLayout(4, edges);
  assert.deepEqual(layout, chart.computeLayout(4, edges));
  for (const values of Object.values(layout)) {
    assert.equal(values.length, 4);
    assert.ok(values.every(Number.isFinite));
  }
  assert.deepEqual(chart.computeLayout(0, []), { x: [], y: [], nodeSize: [] });
  assert.throws(() => chart.computeLayout(2, edges), RangeError);
});
