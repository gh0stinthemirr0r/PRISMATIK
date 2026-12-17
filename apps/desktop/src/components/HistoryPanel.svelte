<script lang="ts">
  import { change, compact, intervals, percent, stamp, usd, type Asset, type Snapshot } from "$lib/markets";
  import AssetMark from "./AssetMark.svelte";
  import MultiScaleChart from "./MultiScaleChart.svelte";
  let { asset, data, select, candles = $bindable(), averages=$bindable(), external, inspect, focus, expand }:
    { asset: Asset; data: Snapshot; select: (value:number)=>void; candles:boolean;averages:boolean;
      external:number|null; inspect:(t:number|null)=>void;focus:boolean;expand:()=>void } = $props();
  const quote = $derived(data.quotes.find(q=>q.symbol===asset.symbol)!);
  const crypto = $derived(asset.market==="crypto");
  const priceChange = $derived(change(quote));
  const pair = $derived(asset.symbol+(crypto ? "/USD" : ""));
  const range = $derived(crypto ? "24h" : "Daily");
</script>

<section>
  <header>
    <div class="asset">
      <AssetMark symbol={asset.symbol} size={33}/>
      <div><h1>{pair}</h1><small>{asset.name}</small></div>
    </div>
    <div class="quote"><strong>{usd(quote.price)}</strong>
      <span class:loss={priceChange<0} title={crypto?"Change since midnight UTC":"Change from daily open"}>{priceChange<0?"↘":"↗"} {percent(priceChange)}</span>
    </div>
    <div class="stats">
      <div><small>{range} high</small>{usd(quote.high)}</div>
      <div><small>{range} low</small>{usd(quote.low)}</div>
      <div><small>{range} volume</small>{compact(quote.volume)} {crypto?asset.symbol:"sh"}</div>
    </div>
  </header>
  {#if quote.eventTime}<time>Last IEX trade · {stamp(quote.eventTime)} · Change vs daily open</time>{/if}
  <div class="toolbar">
    <div class="group" role="group" aria-label="Bar interval">
      {#each intervals as t}
        <button aria-pressed={data.interval===t} onclick={()=>select(t)}>{t===60?"1h":t+"m"}</button>
      {/each}
    </div>
    <div class="group" role="group" aria-label="Chart style">
      <button aria-label="Candlestick chart" title="Candles" aria-pressed={candles} onclick={()=>candles=true}>
        <svg viewBox="0 0 20 20"><path d="M6 3v4m0 8v3M4 7h4v8H4zM14 1v3m0 7v5m-2-12h4v7h-4z"/></svg>
      </button>
      <button aria-label="Line chart" title="Line" aria-pressed={!candles} onclick={()=>candles=false}>
        <svg viewBox="0 0 20 20"><path d="M1 16 7 9l4 3 8-9"/></svg>
      </button>
    </div>
    <button class="study" title="Toggle 9 and 21 bar moving averages" aria-label="Moving averages" aria-pressed={averages} onclick={()=>averages=!averages}>
      <svg viewBox="0 0 20 20"><path d="M1 16C6 5 9 17 13 9L18 3M1 11C7 1 10 12 14 4"/></svg>
      <span>Moving averages</span><b>MA</b>
    </button>
    <small class="caption">{crypto?"Last bar forming":"IEX · gaps marked"}</small>
    <button class="expand" onclick={expand} aria-label={focus?"Restore panels":"Expand chart"} title={focus?"Restore panels (Esc)":"Expand chart"}>
      <svg viewBox="0 0 20 20"><path d={focus?"M7 2v5H2m11-5v5h5M2 13h5v5m6 0v-5h5":"M2 7V2h5m6 0h5v5M2 13v5h5m6 0h5v-5"}/></svg>
    </button>
  </div>
  {#key pair+":"+data.interval}
    <MultiScaleChart data={data.bars} interval={data.interval} {candles} {averages} symbol={pair} {external} {inspect}/>
  {/key}
</section>
<style>
  section { display:flex; flex-direction:column; padding:0 15px 12px; height:100%; min-height:0; container-type:inline-size; }
  header,.asset,.quote,.stats,.toolbar,.group,button { display:flex;align-items:center; }
  header { min-height:72px; padding:10px 0; gap:clamp(14px,2.5cqi,38px); flex-wrap:wrap; }
  .asset,.quote {gap:10px;}
  h1 {font-size:18px; font-weight:600; margin:0; letter-spacing:-.025em;}
  small,time {color:var(--color-text-tertiary);font:11px var(--font-sans);}
  small{display:block;}
  time{margin-bottom:9px;}
  .quote {padding-left:clamp(14px,2.5cqi,38px); border-left:1px solid var(--color-border-default);}
  strong{font-size:clamp(23px,3.15cqi,34px); font-weight:600;letter-spacing:-.04em;}
  .quote span { font:500 12px var(--font-mono);padding:4px 6px;border-radius:4px;color:var(--color-up);background:color-mix(in srgb,currentColor 10%,transparent);}
  .quote span.loss{color:var(--color-down);}
  .stats {margin-left:auto; gap:clamp(14px,3cqi,48px);font:500 12px var(--font-mono);}
  .stats small { margin-bottom:4px; }
  .toolbar {margin:0 -15px; padding:5px 10px; border-block:1px solid var(--color-border-default); gap:9px; background:color-mix(in srgb,var(--color-surface-solid) 50%,transparent); }
  .group{ gap:3px; padding-right:9px; border-right:1px solid var(--color-border-default); }
  button { gap:6px; background:none; color:var(--color-text-secondary); border:0; font-size:12px; font-weight:500; min-width:30px; height:26px; cursor:pointer; border-radius:4px;justify-content:center; }
  button[aria-pressed=true] { color:var(--color-brand-primary); background:var(--color-brand-primary-soft); }
  button:hover { color:var(--color-text-primary);background:var(--color-surface-2); }
  svg { width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round; }
  .caption { margin-left:auto; font:10px var(--font-mono); }
  .study b{display:none;}
  @media(min-width:961px) and (max-height:775px){ header{min-height:58px; padding-block:7px;} section {padding-bottom:8px;} }
  @container(max-width:675px){.stats{width:100%;justify-content:space-between;}.stats small{display:inline-block;margin-right:6px;margin-bottom:0;}header{row-gap:8px;}.caption{display:none;}.expand{margin-left:auto;} .study span{display:none;}.study b{display:inline;font-weight:500;} }
  @container(max-width:470px){.stats small{display:block;margin-bottom:2px;} .stats {font-size:11px;gap:4px;} .quote{padding:0;border:none;margin-left:auto;gap:5px;} .quote span{font-size:10px;} .asset {gap:6px;} h1{font-size:15px;} strong{font-size:20px;} .group{gap:1px;padding-right:5px;} .toolbar{gap:4px;} .study svg{display:none;} button{min-width:26px;} }
</style>
