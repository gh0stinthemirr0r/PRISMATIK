<script lang="ts">
  import { feeds, enable, temporaryFeeds } from "./feed";
  import { sources, type Market } from "./markets";

  let { market = "crypto" }: { market?: Market } = $props();
</script>

<button type="button" role="switch" aria-checked={$feeds[market]} aria-label={sources[market] + " market data"}
  title={($feeds[market] ? "Pause " : "Enable ") + sources[market] + " requests" +
    ($temporaryFeeds[market] ? " · Storage unavailable, changes are temporary" : " · Saved on this device")}
  onclick={() => enable(market, !$feeds[market])}>
  <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24">
    {#if market === "crypto"}
      <path fill="#9372ff" d="M1 12a11 11 0 1 1 22 0v7a2 2 0 1 1-4 0v-6h-2v6a2 2 0 1 1-4 0v-6h-2v6a2 2 0 1 1-4 0v-6H5v6a2 2 0 1 1-4 0Z"/>
    {:else}
      <path fill="#f1b439" d="m1 20 5-11 5-2 2-6 7 6 3 1-2 4-7-1-2 9H8l1-6-4 6Z"/>
    {/if}
  </svg>
  {sources[market]} <span></span>
</button>

<style>
  button { cursor:pointer; color:var(--color-text-primary); background:var(--color-surface-1); border:1px solid var(--color-border-default); border-radius:9px; display:inline-flex; align-items:center; justify-content:center; gap:9px; padding:0 12px; min-height:38px; font:600 13px var(--font-sans); white-space:nowrap; }
  button:hover { border-color:var(--color-border-strong); }
  span { display:flex; padding:3px; background:var(--color-chart-muted); width:32px; border-radius:14px; }
  span::before { content:""; width:12px; height:12px; border-radius:100%; background:var(--color-surface-1); transition: transform .2s; }
  button[aria-checked=true] span { background:var(--color-brand-primary); box-shadow:0 0 10px color-mix(in srgb,var(--light-split) calc(24% * var(--light-power)),transparent); }
  button[aria-checked=true] span::before { transform:translateX(14px); }
</style>
