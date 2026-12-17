<script lang="ts">
  import { compact, percent, utc, stamp, usd, type Snapshot } from "$lib/markets";
  import { buildSurface, type Metric } from "$lib/surface";
  import MarketScene from "./MarketScene.svelte";
  let {data,expanded,link,inspect,external}:{
    data:Snapshot;expanded:boolean;link:string;inspect:(time:number|null)=>void;external:number|null;
  }=$props();
  const metrics:Metric[]=["Return","Volume","Range"];
  let metric=$state<Metric>("Return");
  let hovered=$state<{time:number;depth:number}|null>(null);
  const grid=$derived(buildSurface(data.bars,metric,data.interval));
  const position=$derived(grid?.bars.findIndex(b=>b.time===(external??hovered?.time))??-1);
  const depth=$derived(hovered?.depth??Math.min(9,grid?.rows??1));
  const index=$derived(grid&&position>=0 ? (depth-1)*grid.cols+position : -1);
  const fmt=(n:number)=>metric==="Volume"?compact(n):metric==="Return"?percent(n):n.toFixed(2)+"%";
  function select(i:number){
    if(i<0||!grid){hovered=null;inspect(null);return;}
    const bar=grid.bars[i%grid.cols];
    hovered={time:bar.time,depth:Math.floor(i/grid.cols)+1};
    inspect(bar.time);
  }
  const explanation=$derived(metric==="Return"?"Percentage change from the close N bars earlier":
    metric==="Volume"?"Mean volume over the trailing N bars":"Percentage from the lowest low to the highest high over N bars");
</script>

<section class:expanded>
  <header>
    <h2><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m1 8 9-5 9 5-9 5Zm0 4 9 5 9-5"/></svg>{expanded ? data.asset+" · " : ""}3D surface</h2>
    <div role="group" aria-label="Surface metric">
      {#each metrics as item}
        <button aria-pressed={metric===item} onclick={()=>metric=item}>{item}</button>
      {/each}
    </div>
    <a href={link} data-sveltekit-noscroll title={expanded?"Restore panels":"Expand surface"} aria-label={expanded?"Restore panels":"Expand surface"}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d={expanded?"M7 2v5H2m11-5v5h5M2 13h5v5m6 0v-5h5":"M2 7V2h5m6 0h5v5M2 13v5h5m6 0h5v-5"}/></svg>
    </a>
  </header>
  {#if grid}
    <div class="legend" title={explanation}>
      {#if index>=0}
        <span>{expanded ? stamp(grid.bars[position].time*1000):utc(grid.bars[position].time*1000).slice(0,5)+" UTC"} · {depth} {depth===1?"bar":"bars"}</span>
        <strong>{fmt(grid.values[index])}</strong>
        {#if expanded}<span>Close {usd(grid.bars[position].close)}</span>{/if}
      {:else}
        <span>{fmt(grid.min)}</span><i></i><span>{fmt(grid.max)}</span>
        <span class="hint">Drag to rotate</span>
      {/if}
    </div>
    <div class="viewport">
      <MarketScene surface={grid} {index} inspect={select} {expanded}/>
    </div>
    <footer>
      <span>Time → {grid.cols} × {data.interval===60?"1h":data.interval+"m"}</span>
      <span>Depth ↗ 1–{grid.rows} bars</span>
    </footer>
    {#if expanded}
      <aside><b>{explanation}.</b> Inspect with the arrow keys, rotate with Shift and arrows or drag. Home resets the view. Lookbacks count observed bars across gaps.</aside>
    {/if}
  {:else}
    <aside>This surface requires four or more valid bars.</aside>
  {/if}
</section>
<style>
  section { display:flex; flex-direction:column; min-width:0; position:relative; height:100%; overflow:hidden; container-type:inline-size; }
  header,h2,header div,a,.legend,footer { display:flex; align-items:center; }
  header { gap:9px; padding:0 12px 0 14px; min-height:41px; border-bottom:1px solid var(--color-border-default); }
  h2 { gap:7px; margin:0; font-size:14px; letter-spacing:-.02em; font-weight:600; white-space:nowrap; }
  svg { width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linejoin:round;stroke-linecap:round; }
  h2 svg {color:var(--color-brand-primary);}
  header div {margin-left:auto;gap:2px;}
  button,a { padding:5px 7px; border:0; cursor:pointer; background:none; border-radius:4px; color:var(--color-text-secondary); font:500 11px var(--font-sans);}
  button[aria-pressed=true] {color:var(--color-brand-primary);background:var(--color-brand-primary-soft);}
  button:hover,a:hover {color:var(--color-text-primary);background:var(--color-surface-2);}
  a {padding:5px;}
  .viewport { flex:1; min-height:122px; position:relative;
    background:radial-gradient(ellipse at center, color-mix(in srgb,var(--color-chart-accent) 16%,transparent),transparent 70%); }
  .legend,footer { padding:0 14px; font:10px var(--font-mono); gap:8px; color:var(--color-text-tertiary); height:29px; }
  .legend {position:relative;z-index:1;}
  .hint { margin-left:auto; }
  .legend strong { color:var(--color-chart-secondary); font-weight:500; font-size:12px;}
  .legend i { width:52px; height:4px; border-radius:3px; background:linear-gradient(90deg,var(--color-chart-accent),var(--color-brand-primary),var(--color-chart-secondary)); }
  footer{ justify-content:space-between; }
  aside { padding:12px 14px; border-top:1px solid var(--color-border-default); color:var(--color-text-secondary); font-size:12px; line-height:1.5; }
  .expanded .viewport{min-height:340px;}
  @media(min-width:961px) and (max-height:775px){.viewport{min-height:103px;}.legend,footer{height:23px;}}
  .expanded .legend,.expanded footer{font-size:12px;height:35px;}
  @container(max-width:366px){ header{gap:3px;padding:0 7px;} h2{font-size:13px;} h2 svg{display:none;} button{padding:5px;} }
</style>
