// Multi-Scale Trend Decomposition
// P1-EX-05 / Architecture Evolution §46

import type { CandlestickPoint } from './index.js';

/**
 * Trailing-window display series for OHLCV charts.
 */
export interface ScaleDecomposition {
  scale: string;
  name: string;
  values: number[];
  interpretation: 'trend' | 'regime_shift' | 'noise';
}

/** Multi-scale decomposition using moving average profiles */
export class MultiScaleTrendDecomposer {
  private scales: { [key: string]: (data: number[]) => number[] } = {
    // Trend components
    'trend-1d': data => this.movingAverage(data, 20),
    'trend-5d': data => this.movingAverage(data, 60),

    // Volatility regimes (thresholds)
    'vol-high': data => this.volatilityRegime(data, 1.5),
    'vol-low': data => this.volatilityRegime(data, 0.7),

    // Seasonal components
    'intraday': data => this.seasonalComponent(data, 5), // 5-minute bars
  };

  constructor() {}

  movingAverage(data: number[], window: number): number[] {
    if (!Number.isSafeInteger(window) || window <= 0) {
      throw new RangeError("Moving average window must be a positive integer.");
    }
    const result: number[] = [];
    let sum = 0;

    for (let i = 0; i < data.length; i++) {
      sum += data[i];
      if (i >= window) sum -= data[i - window];
      result.push(sum / Math.min(i + 1, window));
    }

    return result;
  }

  volatilityRegime(prices: number[], threshold: number): number[] {
    const returns = prices.slice(1).map((p, i) => p / prices[i] - 1);
    const rollingVol = this.movingAverage(returns.map(r => r ** 2), 20);

    return rollingVol.map(v => v > threshold ? 1 : 0);
  }

  seasonalComponent(data: number[], period: number): number[] {
    // A point at i must not include any close after i.
    return this.movingAverage(data, period);
  }

  /** Decompose OHLCV series into multi-scale components */
  decompose(candles: CandlestickPoint[]): ScaleDecomposition[] {
    const prices = candles.map((c) => c.close);

    return [
      {
        scale: 'trend-1d',
        name: 'Trend (20MA)',
        values: this.movingAverage(prices, 20),
        interpretation: 'trend' as const,
      },
      {
        scale: 'vol-high',
        name: 'High Volatility Regime',
        values: this.volatilityRegime(prices, 1.5),
        interpretation: 'regime_shift' as const,
      },
      {
        scale: 'intraday',
        name: 'Trailing mean (7 bars)',
        values: this.seasonalComponent(prices, 7),
        interpretation: 'trend' as const,
      },
    ];
  }
}

export default MultiScaleTrendDecomposer;
