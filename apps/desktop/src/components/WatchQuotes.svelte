<script lang="ts">
  import { tick } from "svelte";
  import AssetMark from "./AssetMark.svelte";
  import { marketLink } from "$lib/destinations";
  import { issues } from "$lib/feed";
  import { change, compact, instruments, percent, position, sources, stamp, usd, utc, type Quote } from "$lib/markets";
  import { watchId, type WatchItem } from "$lib/watchlists";
  import type { WatchRows } from "$lib/watchLive";

  let { items, quotes, subscribed, remove, discover }: {
    items: WatchItem[];
    quotes: WatchRows;
    subscribed: boolean;
    remove: (item: WatchItem) => void;
    discover: () => void;
  } = $props();

  const base = $props.id();
  const labels = {
    disabled: "Feed off", loading: "Waiting", ready: "Current", stale: "Stale",
    busy: "Busy", missing: "No quote", error: "Feed issue",
  };
  const explanations = {
    disabled: "Turn on this feed to include it in updates.",
    loading: "Waiting for the next batch from the local connector.",
    ready: "This is the most recent validated observation.",
    stale: "The observation or last trade is older than the freshness limit.",
    busy: "The connector is busy. The subscription will retry.",
    missing: "This symbol has no quote in the latest response.",
    error: "Check this source in Feeds and restart the subscription.",
  };
  const known = new Map(instruments.map(asset => [watchId(asset), asset]));
  let sort = $state("list");
  let expanded = $state("");
  let rowsHost: HTMLUListElement;
  const rows = $derived.by(() => {
    const all = items.map(item => {
      const key = watchId(item);
      const reading = subscribed ? quotes[key] : undefined;
      const quote = reading?.status === "ready" ? reading.quote : undefined;
      return { item, key, asset: known.get(key), reading, quote };
    });
    if (sort === "symbol") all.sort((a, b) => a.item.symbol.localeCompare(b.item.symbol));
    if (sort === "market") all.sort((a, b) => a.item.market.localeCompare(b.item.market));
    if (sort === "gainers" || sort === "losers") {
      all.sort((a, b) => a.quote && b.quote
        ? (sort === "gainers" ? 1 : -1) * (change(b.quote) - change(a.quote))
        : Number(!!b.quote) - Number(!!a.quote));
    }
    return all;
  });
  const live = $derived(rows.flatMap(row => row.quote ? [row.quote] : []));
  const rising = $derived(live.filter(q => q.price > q.open).length);
  const falling = $derived(live.filter(q => q.price < q.open).length);
  const flat = $derived(live.length - rising - falling);

  // Preserve small USD prices without rounding a real quote down to zero.
  const tiny = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 6 });
  const price = (value: number) => value >= .1 ? usd(value) : "$" + (value < 1e-9 ? value.toExponential(5) : tiny.format(value));
  function movement(q: Quote) {
    const value = change(q);
    if (!Number.isFinite(value)) return "—";
    return value !== 0 && Math.abs(value) < .01 ? (value > 0 ? "+" : "−") + "<0.01%" : percent(value);
  }
  async function drop(item: WatchItem, index: number) {
    if (expanded === watchId(item)) expanded = "";
    remove(item);
    await tick();
    // Keep keyboard focus on a safe inspection control after removal.
    const next = rowsHost?.querySelectorAll<HTMLButtonElement>(".inspect");
    if (next?.length) next[Math.min(index, next.length - 1)].focus({ preventScroll: true });
    else discover();
  }
</script>

<div class="quotes">
  <header>
    <div class="count">
      {#if subscribed}
        <b>{live.length} / {items.length}</b> current
      {:else}
        <b>{items.length}</b> {items.length === 1 ? "symbol" : "symbols"}
      {/if}
    </div>
    {#if live.length}
      <div class="breadth">
        <span class="up">↑ {rising}</span>
        <div class="meter" aria-hidden="true">
          <i class="up" style:flex={rising}></i><i style:flex={flat}></i><i class="down" style:flex={falling}></i>
        </div>
        <span class="down">↓ {falling}</span>
        <span>{flat} flat</span>
      </div>
    {/if}
    <select bind:value={sort} aria-label="Sort symbols">
      <option value="list">List order</option>
      <option value="symbol">Symbol A–Z</option>
      <option value="market">Market</option>
      <option value="gainers">Top gainers</option>
      <option value="losers">Top losers</option>
    </select>
  </header>
  <div aria-hidden="true" class="head grid">
    <span>Instrument</span><span class="source">Source</span>
    <span class="range">Low – High</span><span class="last">Last · USD</span>
    <span class="move">vs open</span><span class="time">Seen · UTC</span>
  </div>
  <ul bind:this={rowsHost}>
    {#each rows as { item, asset, key, quote, reading }, index (key)}
      {@const status = reading?.status ?? "loading"}
      {@const opened = expanded === key}
      {@const pair = item.symbol + (item.market === "crypto" ? "/USD" : "")}
      {@const description = base + "-source-" + index}
      <li class:opened>
        <div class="entry">
          <button class="inspect grid" type="button" aria-expanded={opened}
            aria-controls={opened ? description : undefined} onclick={() => expanded = opened ? "" : key}>
            <span class="identity">
              {#if asset}
                <AssetMark symbol={asset.symbol} size={28}/>
              {:else}
                <span class="mark" class:stock={item.market === "stocks"} aria-hidden="true">{item.symbol.slice(0,2)}</span>
              {/if}
              <span class="name">
                <b>{pair}</b>
                <small>{asset?.name ?? (item.market === "stocks" ? "US equity" : "USD spot")}</small>
              </span>
            </span>
            <span class="source">{sources[item.market]}</span>
            {#if quote}
              <span class="range" title={price(quote.low) + " – " + price(quote.high)}>
                {#if quote.high > quote.low && quote.price >= quote.low && quote.price <= quote.high}
                  <i style:left={position(quote) + "%"}></i>
                {:else if quote.price < quote.low || quote.price > quote.high}
                  <small>Outside range</small>
                {/if}
              </span>
              <span class="last">{price(quote.price)}</span>
              <span class="move" class:up={quote.price > quote.open} class:down={quote.price < quote.open}>
                {movement(quote)}
              </span>
              <span class="time">{reading?.observedAt ? utc(reading.observedAt) : "—"}</span>
            {:else}
              <span class="status" class:warning={subscribed && status !== "loading" && status !== "disabled"}>
                {subscribed ? labels[status] : "Paused"}
              </span>
            {/if}
            <svg class="caret" aria-hidden="true" viewBox="0 0 20 20"><path d="m5 8 5 5 5-5"/></svg>
          </button>
          {#if asset}
            <a href={marketLink(asset)} title="Open market analysis" aria-label={"Analyze " + pair}>
              <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M2 15 8 8l4 4 6-9m-6 0h6v6"/></svg>
            </a>
          {/if}
          <button class="remove" type="button" title="Remove from list" aria-label={"Remove " + pair + " from list"}
            onclick={() => drop(item, index)}>
            <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M5 5l10 10M15 5 5 15"/></svg>
          </button>
        </div>
        {#if opened}
          <div id={description} class="detail">
            <p><b>{sources[item.market]}</b> · {item.market === "stocks" ? "IEX only · Daily range and open" : "USD spot · 24h range · Open at 00:00 UTC"}</p>
            {#if quote}
              <dl>
                <div><dt>Open</dt><dd>{price(quote.open)}</dd></div>
                <div><dt>Low</dt><dd>{price(quote.low)}</dd></div>
                <div><dt>High</dt><dd>{price(quote.high)}</dd></div>
                <div><dt>Volume</dt><dd>{compact(quote.volume)}</dd></div>
              </dl>
              {#if reading?.observedAt}<p>Observed {stamp(reading.observedAt)}</p>{/if}
              {#if quote.eventTime}<p>Trade {stamp(quote.eventTime)}</p>{/if}
              {#if reading?.hash}<p>Source digest <code>{reading.hash}</code></p>{/if}
            {:else}
              <p>{!subscribed ? "Subscribe to this list to request prices." : reading?.issue ? issues[reading.issue] : explanations[status]}</p>
            {/if}
          </div>
        {/if}
      </li>
    {/each}
  </ul>
</div>

<style>
  .quotes { container-type:inline-size; font-size:12px; color:var(--color-text-secondary); }
  header,.entry,.breadth,.identity,.meter,.count { display:flex; align-items:center; }
  header { padding:9px 16px; gap:12px; flex-wrap:wrap; border-block:1px solid var(--color-border-default); }
  .count { gap:6px; }
  b { color:var(--color-text-primary); font-weight:600; }
  .breadth { gap:8px; font:11px var(--font-mono); }
  .meter { width:clamp(50px,9cqw,132px);height:4px;overflow:hidden;border-radius:2px; }
  i { display:block; background:currentColor; height:100%; }
  header select { margin-left:auto; padding:5px 6px; color:var(--color-text-secondary); background:var(--color-surface-solid); font:500 12px var(--font-sans); cursor:pointer; }
  .grid {
    display:grid; align-items:center; gap:8px;
    grid-template-columns:minmax(120px,1.5fr) 78px minmax(62px,1fr) minmax(109px,1fr) minmax(78px,.65fr) 80px 16px;
    padding:0 10px 0 16px;
  }
  .head { margin-right:76px; color:var(--color-text-tertiary); font:10px var(--font-mono); letter-spacing:.06em; text-transform:uppercase; min-height:34px; }
  .last,.move,.time,.status { text-align:right; }
  ul { list-style:none; margin:0; padding:0; max-height:clamp(320px,59dvh,820px); overflow:auto; }
  li { border-top:1px solid var(--color-border-default); }
  .entry { padding-right:8px; }
  button,a { cursor:pointer; padding:0; border:0; border-radius:5px; color:inherit; background:none; }
  .inspect { flex:1; min-width:0; text-align:left; min-height:var(--studio-watch,57px); margin-right:auto; }
  .inspect:focus-visible { outline-offset:-2px; }
  .entry:hover,.opened { background:var(--color-surface-2); }
  .entry a,.remove { display:grid; flex:none; place-items:center; width:34px; height:34px; }
  .entry a:hover,.remove:hover { background:var(--color-surface-solid); color:var(--color-brand-primary); }
  .entry a { color:var(--color-brand-primary); }
  .remove { color:var(--color-text-tertiary); margin-left:auto; }
  .remove:hover { color:var(--color-down); }
  .entry:not(:has(a)) .remove { margin-left:34px; }
  svg { stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; fill:none; height:17px; width:17px; }
  .caret { grid-column:-2; color:var(--color-text-tertiary); }
  .opened .caret { transform:rotate(180deg); }
  .identity { min-width:0; gap:9px; }
  .identity :global(svg),.mark { flex:none; }
  .mark { display:grid;place-items:center;border-radius:50%;width:28px;height:28px;font:600 11px var(--font-mono);
    color:var(--color-text-primary); background:color-mix(in srgb,var(--light-ray) 12%,var(--color-surface-solid)); border:1px solid var(--color-border-strong); }
  .stock { border-radius:8px; background:var(--color-brand-primary-soft); }
  .name { display:grid; min-width:0; gap:2px; }
  .name b { font-size:13px;overflow-wrap:anywhere; }
  small { font-size:11px; overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .source {font-size:11px;}
  .inspect .range { position:relative; height:4px; border-radius:3px; margin-right:9px; background:linear-gradient(90deg,var(--color-border-strong),var(--light-split),var(--light-ray)); }
  .range i { position:absolute; top:-2px;height:8px;width:8px;transform:translateX(-50%);border-radius:50%; color:var(--color-text-primary);box-shadow:0 0 0 2px var(--color-surface-1); }
  .range:has(small) { height:auto; background:none; }
  .inspect :is(.last,.time,.move) { font:500 12px var(--font-mono); overflow-wrap:anywhere; }
  .inspect .last { color:var(--color-text-primary); font-size:13px; }
  .inspect .time {font-size:11px;}
  .status { grid-column:3/-2; color:var(--color-text-tertiary); }
  .up {color:var(--color-up);} .down {color:var(--color-down);} .warning {color:var(--color-warning);}
  .detail { border-left:2px solid var(--color-brand-primary); padding:6px 18px 14px; line-height:1.45; }
  dl { display:flex; flex-wrap:wrap; gap:10px 24px; margin:10px 0; }
  dt { color:var(--color-text-tertiary); font-size:11px; }
  dd,code { margin:3px 0 0;font:12px var(--font-mono);color:var(--color-text-primary);overflow-wrap:anywhere; }
  p { margin:4px 0; overflow-wrap:anywhere; }
  @container(max-width:775px) {
    .grid {grid-template-columns:minmax(130px,1.4fr) minmax(55px,1fr) minmax(100px,.95fr) minmax(72px,.65fr) 16px;}
    .source,.time {display:none;}
    .status {grid-column:2/-2;}
  }
  @container(max-width:555px) {
    .grid {grid-template-columns:minmax(96px,1fr) minmax(96px,.85fr) 75px 16px; padding-left:12px;}
    .range {display:none;}
    .breadth { order:3; width:100%; }
    .meter { flex:1; }
  }
  @container(max-width:440px) {
    header {padding:8px 10px;}
    .grid {grid-template-columns:minmax(80px,1fr) minmax(80px,.9fr); gap:2px 5px;padding:7px 4px 7px 10px;}
    .head .move,.caret {display:none;}
    .identity,.status {grid-row:1/3;}
    .status,.inspect .move,.inspect .last {grid-column:2;}
    .identity {gap:5px;}
    .inspect .last,.inspect .move { font-size:11px; }
    .name b {font-size:12px;}
    .entry {padding-right:2px;}
    .head {margin-right:70px;font-size:9px;}
  }
  @container(max-width:350px) {
    .mark,.identity :global(svg) { display:none; }
    .grid {grid-template-columns:minmax(60px,1fr) minmax(76px,1.1fr);}
  }
  @media (pointer:coarse) { header select {min-height:38px;} .remove,.entry a { height:42px; } }
</style>
