import type { CandlestickPoint, ChartBackend, ChartCommand, ChartTheme } from "./index.js";

/** The UI supplies the renderer, including conversions to its native time type. */
export interface CandleChart {
  setCandles(candles: CandlestickPoint[]): void;
  applyTheme(theme: ChartTheme): void;
  fitContent(): void;
  remove(): void;
}

/** Command adapter for the Lightweight Charts renderer owned by the UI. */
export class LightWeightChartAdapter implements ChartBackend {
  readonly kind = "lightweight-charts";
  readonly capabilities = {
    candlesticks: true,
    line: false,
    volume: false,
    liveAppend: false,
    themes: true,
  };
  private chart: CandleChart | null = null;
  private readonly createChart: (target: HTMLElement) => CandleChart;

  constructor(createChart: (target: HTMLElement) => CandleChart) {
    this.createChart = createChart;
  }

  async mount(target: HTMLElement): Promise<void> {
    this.chart?.remove();
    this.chart = null;
    this.chart = this.createChart(target);
  }

  async apply(command: ChartCommand): Promise<void> {
    if (!this.chart) throw new Error("Mount the chart before sending commands.");
    switch (command.kind) {
      case "setCandles":
        this.chart.setCandles(command.candles);
        break;
      case "setTheme":
        this.chart.applyTheme(command.theme);
        break;
      case "fitContent":
        this.chart.fitContent();
        break;
    }
  }

  async dispose(): Promise<void> {
    this.chart?.remove();
    this.chart = null;
  }
}

export default LightWeightChartAdapter;
