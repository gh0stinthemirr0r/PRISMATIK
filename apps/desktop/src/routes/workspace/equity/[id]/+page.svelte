<script lang="ts">
  import { page } from "$app/state";
  import { invoke, isTauri } from "@tauri-apps/api/core";
  import { PriceChart } from "@prismatik/ui";
  import type { CandlestickPoint } from "@prismatik/chart-contracts";

  type EquityBars = {
    symbol: string;
    currency: string;
    provider: string;
    retrievedAt: string;
    bars: CandlestickPoint[];
  };

  const symbol = $derived((page.params.id ?? "").trim().toUpperCase());
  const percent = new Intl.NumberFormat("en-US", {
    style: "percent",
    signDisplay: "exceptZero",
    minimumFractionDigits: 2,
  });

  async function loadAsset(requested: string) {
    const data = await invoke<EquityBars>("get_equity_bars", { symbol: requested });
    const latest = data.bars.at(-1);
    const previous = data.bars.at(-2);
    if (data.symbol !== requested || !latest || !data.provider || !data.retrievedAt) {
      throw new Error("Missing equity data.");
    }
    const change = previous && previous.close > 0 ? latest.close / previous.close - 1 : null;
    return { data, latest, change };
  }
</script>

<svelte:head><title>{symbol} · Equity · PRISMATIK</title></svelte:head>

<main>
  <a href="/workspace/equity">← Equity dashboard</a>
  <header>
    <h1>{symbol}</h1>
    <span class="label">Synthetic · Offline</span>
  </header>

  {#if !isTauri()}
    <p>Open this symbol in the desktop app to inspect its offline bars.</p>
  {:else}
    {#await loadAsset(symbol)}
      <p aria-busy="true">Loading {symbol} bars…</p>
    {:then result}
      <div class="price">
        <strong>{result.latest.close.toFixed(2)} {result.data.currency}</strong>
        {#if result.change !== null}
          <span class:up={result.change > 0} class:down={result.change < 0}>
            {percent.format(result.change)} since previous close
          </span>
        {/if}
      </div>
      <PriceChart candles={result.data.bars} height={360} />
      <p>{result.data.provider} · Retrieved <time datetime={result.data.retrievedAt}>{result.data.retrievedAt}</time></p>
    {:catch}
      <p role="status">No offline bars are available for {symbol}. The desktop demo covers AAPL.</p>
      {#if symbol !== "AAPL"}<a href="/workspace/equity/AAPL">View AAPL demo →</a>{/if}
    {/await}
  {/if}
</main>

<style>
  main {
    box-sizing: border-box;
    max-width: 72rem;
    margin: auto;
    padding: clamp(var(--space-4), 4vw, var(--space-7));
    color: var(--color-text-primary);
    overflow-wrap: anywhere;
  }
  a { color: var(--color-brand-primary); }
  header, .price { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-3); }
  header { margin-block: var(--space-6) var(--space-2); }
  h1 { margin: 0; font-size: var(--font-size-3xl); letter-spacing: -0.04em; }
  .label { color: var(--color-warning); text-transform: uppercase; letter-spacing: 0.06em; }
  .price, .label, p { font: var(--font-size-sm) var(--font-mono); }
  .price { margin-bottom: var(--space-5); }
  .price, p { color: var(--color-text-secondary); }
  strong { color: var(--color-text-primary); font-size: var(--font-size-xl); }
  .up { color: var(--color-up); }
  .down { color: var(--color-down); }
</style>
