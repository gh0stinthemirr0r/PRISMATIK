import type { ChartTheme, CandlestickPoint } from "./index.js";

/**
 * Experimental WebGL2 canvas and candle buffer for the GPU renderer.
 * This prepares data only. Use PriceChart for the rendered chart.
 */
export class WgpuCanvasAdapter {
  private canvas: HTMLCanvasElement | null = null;
  private theme: Partial<ChartTheme>;
  private buffers = { candles: new Float32Array(0), count: 0, origin: 0 };

  constructor(theme: Partial<ChartTheme> = {}) {
    this.theme = theme;
  }

  async mount(targetId: string): Promise<void> {
    this.dispose();
    const target = document.getElementById(targetId);
    if (!(target instanceof HTMLCanvasElement) || !target.getContext("webgl2")) {
      throw new Error("WebGL2 canvas unavailable.");
    }
    this.canvas = target;
    this.resize();
    window.addEventListener("resize", this.resize);
  }

  readonly resize = (): void => {
    if (!this.canvas) return;
    const { clientWidth, clientHeight } = this.canvas;
    if (clientWidth && clientHeight) {
      this.canvas.width = clientWidth;
      this.canvas.height = clientHeight;
    }
  };

  setCandles(candles: CandlestickPoint[]): void {
    // Relative seconds preserve intraday spacing in a single-precision buffer.
    const origin = candles[0]?.time ?? 0;
    const data = new Float32Array(candles.length * 6);
    candles.forEach((c, index) => {
      data.set([c.time - origin, c.open, c.high, c.low, c.close, c.close >= c.open ? 1 : -1], index * 6);
    });
    this.buffers = { candles: data, count: candles.length, origin };
  }

  applyTheme(theme: ChartTheme): void {
    this.theme = theme;
  }

  dispose(): void {
    if (this.canvas) window.removeEventListener("resize", this.resize);
    this.canvas = null;
    this.buffers = { candles: new Float32Array(0), count: 0, origin: 0 };
  }
}

export default WgpuCanvasAdapter;
