// Correlation Cartogram & Multi-Scale Decomposition
// P1-EX-04 / Architecture Evolution §45

import type { CandlestickPoint } from './index.js';

/** An externally supplied edge. Layout does not estimate correlations. */
export interface CorrelationMatrix {
  asset1: string;
  asset2: string;
  pearson_correlation: number;
  mutual_information: number; // For non-linear relationships
  edge_weight: number;        // Visualization weight (0-1)
}

export class CorrelationCartogramBuilder {
  private covarianceMatrix: Map<string, Map<string, number>> = new Map();
  private windowSize: number = 126;

  constructor(windowSize?: number) {
    this.windowSize = windowSize || 126;
  }

  /** Index the supplied correlations by asset. */
  build(correlations: CorrelationMatrix[]): void {
    this.covarianceMatrix.clear();
    correlations.forEach((corr) => {
      if (!this.covarianceMatrix.has(corr.asset1)) {
        this.covarianceMatrix.set(corr.asset1, new Map());
      }
      const row = this.covarianceMatrix.get(corr.asset1)!;
      row.set(corr.asset2, corr.pearson_correlation);
    });
  }

  /** Force-directed layout algorithm for cartogram visualization */
  computeLayout(nodes: number, edges: CorrelationMatrix[]): {
    x: number[];
    y: number[];
    nodeSize: number[];
  } {
    // Match the first occurrence of each asset to a node, independent of edge count.
    const ids = new Map<string, number>();
    const indexOf = (asset: string) => {
      if (!ids.has(asset)) ids.set(asset, ids.size);
      return ids.get(asset)!;
    };
    const links = edges.map(edge => ({
      from: indexOf(edge.asset1),
      to: indexOf(edge.asset2),
      weight: Math.abs(edge.pearson_correlation),
    }));
    if (!Number.isSafeInteger(nodes) || nodes < ids.size) {
      throw new RangeError("Node count must cover all assets.");
    }

    // A deterministic ring avoids moving the entire layout on every refresh.
    const x = Array.from({ length: nodes }, (_, i) => Math.cos((2 * Math.PI * i) / nodes));
    const y = Array.from({ length: nodes }, (_, i) => Math.sin((2 * Math.PI * i) / nodes));
    const nodeSize = Array<number>(nodes).fill(1);
    for (const { from, to, weight } of links) {
      if (!Number.isFinite(weight) || weight > 1) throw new RangeError("Invalid correlation.");
      if (from === to) continue;
      nodeSize[from] = Math.max(nodeSize[from], 1 + Math.sqrt(weight));
      nodeSize[to] = Math.max(nodeSize[to], 1 + Math.sqrt(weight));
      if (weight < 0.95) continue;
      const dx = (x[from] - x[to]) * weight * 0.1;
      const dy = (y[from] - y[to]) * weight * 0.1;
      x[from] += dx;
      x[to] -= dx;
      y[from] += dy;
      y[to] -= dy;
    }

    return { x, y, nodeSize };
  }

  /** Moving-average decomposition with a five-bar seasonal component. */
  decomposeSeries(candles: CandlestickPoint[]): [
    { name: string; values: number[] }, // Trend
    { name: string; values: number[] }, // Seasonal
    { name: string; values: number[] }  // Noise
  ] {
    const prices = candles.map((c) => c.close);
    const n = prices.length;

    if (n < this.windowSize * 2) return [{ name: 'trend', values: prices }, { name: 'seasonal', values: [] }, { name: 'noise', values: [] }];

    // Simple moving average decomposition
    const window = 20;
    const trend = prices.map((_, i) => {
      if (i < window) return prices[i];
      let sum = 0;
      for (let j = 0; j < window; j++) sum += prices[i - j];
      return sum / window;
    });

    const detrended = prices.map((p, i) => p - trend[i]);

    // Seasonal (weekly cycle assumption)
    const seasonal: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i % 5 === 0 && i > 0) { // Weekly pattern
        seasonal.push(detrended[i] - seasonal[seasonal.length - 1]);
      } else {
        seasonal.push(0);
      }
    }

    const noise = detrended.map((d, i) => d - seasonal[i]);

    return [
      { name: 'trend', values: trend },
      { name: 'seasonal', values: seasonal },
      { name: 'noise', values: noise },
    ];
  }
}

export default CorrelationCartogramBuilder;
