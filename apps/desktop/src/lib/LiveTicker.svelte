<script lang="ts">
  import { onMount } from 'svelte';
  import { getLiveQuote, getOrderBook, type TickLive, type OrderBookSnapshot } from '$lib/api';

  const targetSymbol = 'BTC';
  let tickData = $state<TickLive | null>(null);
  let orderBookData = $state<OrderBookSnapshot | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);

  onMount(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    let delay = 1000;

    async function refresh() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const [tick, book] = await Promise.all([
          getLiveQuote(targetSymbol, controller.signal),
          getOrderBook(targetSymbol, controller.signal),
        ]);
        if (!active) return;
        if (tick.symbol !== targetSymbol || book.symbol !== targetSymbol ||
            ![tick.price, tick.bid, tick.ask, tick.spread, tick.timestamp_ms].every(Number.isFinite) ||
            ![...book.bids, ...book.asks].every(level =>
              Number.isFinite(level.price) && Number.isFinite(level.volume))) {
          throw new Error('Invalid ticker response.');
        }
        tickData = tick;
        orderBookData = book;
        error = null;
        delay = 1000;
      } catch {
        controller.abort();
        if (!active) return;
        tickData = null;
        orderBookData = null;
        error = 'Ticker unavailable. Retrying…';
        delay = Math.min(delay * 2, 30000);
      } finally {
        clearTimeout(timeout);
        if (active) {
          loading = false;
          timer = setTimeout(refresh, delay);
        }
      }
    }

    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  });
</script>

<div class="live-ticker">
  <h3>Simulated ticker · {targetSymbol}</h3>

  {#if loading}
    <p>Loading market data...</p>
  {:else if error}
    <div class="error">{error}</div>
  {:else if tickData}
    <div class="price-row">
      <span class="current-price">${tickData.price.toFixed(2)}</span>
      <span class="bid-ask">Bid: ${tickData.bid.toFixed(2)} | Ask: ${tickData.ask.toFixed(2)}</span>
      <span class="spread">{tickData.spread.toFixed(4)} spread</span>
    </div>

    {#if orderBookData}
      <div class="order-book">
        <h4>Order Book</h4>
        <div class="levels">
          {#each orderBookData.asks as ask}
            <div class="level ask">
              <span class="price">${ask.price.toFixed(2)}</span>
              <span class="volume">{ask.volume} vol</span>
            </div>
          {/each}

          <span class="mid-price">— ${tickData.price.toFixed(2)} —</span>

          {#each orderBookData.bids as bid}
            <div class="level bid">
              <span class="price">${bid.price.toFixed(2)}</span>
              <span class="volume">{bid.volume} vol</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <p class="update-time">Tick time · {new Date(tickData.timestamp_ms).toLocaleTimeString()}</p>
  {/if}
</div>

<style>
.live-ticker {
  padding: 16px;
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  font-family: var(--font-sans);
}

h3 {
  margin-top: 0;
  color: var(--color-text-primary);
}

.price-row {
  flex-wrap: wrap;
  display: flex;
  gap: 16px;
  align-items: center;
  margin: 12px 0;
  font-size: 1.1em;
}

.current-price {
  font-weight: bold;
  color: var(--color-text-primary);
  font-size: 1.3em;
}

.bid-ask {
  color: var(--color-text-secondary);
}

.spread {
  color: var(--color-text-secondary);
}

.order-book h4 {
  margin: 12px 0 8px 0;
  font-size: 0.9em;
  text-transform: uppercase;
  letter-spacing: 1px;
}

.levels {
  overflow-x: auto;
  display: flex;
  gap: 4px;
  align-items: center;
  margin-bottom: 8px;
}

.level {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 0.85em;
  text-align: right;
}

.level.ask {
  background-color: color-mix(in srgb, var(--color-down) 12%, transparent);
  color: var(--color-down);
}

.level.bid {
  background-color: color-mix(in srgb, var(--color-up) 12%, transparent);
  color: var(--color-up);
}

.mid-price {
  font-weight: bold;
  padding: 8px 16px;
}

.update-time {
  margin-top: 8px;
  font-size: 0.8em;
  color: var(--color-text-secondary);
}

.error {
  color: var(--color-danger);
  padding: 8px;
  background-color: color-mix(in srgb, var(--color-down) 12%, transparent);
  border-radius: 4px;
}
</style>
