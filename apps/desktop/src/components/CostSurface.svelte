<script lang="ts">
  import {costSurface,stepBps} from "$lib/costSurface";
  import {percent,sources,stamp,type Snapshot} from "$lib/markets";
  import type {StrategyResult} from "$lib/strategy";
  import MarketScene from "./MarketScene.svelte";
  let {data,rule,cost=$bindable()}:{
    data:Snapshot;rule:StrategyResult["id"];cost:number;
  }=$props();
  const model=$derived(costSurface(data.bars,data.interval,rule,data.provider===sources.stocks?"stocks":"crypto"));
  let cursor=$state(-1);
  let open=$state(true);
  const surface=$derived(model?.surface);
  const k=$derived(surface&&cursor>=0&&cursor<surface.values.length?cursor:-1);
  const amount=$derived(k>=0&&surface?Math.floor(k/surface.cols)*stepBps:cost);
</script>
{#if model && surface}
  <section>
    <button class="head" aria-expanded={open} onclick={()=>open=!open}>
      <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" aria-hidden="true"><path d="m2 9 10-6 10 6-10 6zm0 4 10 6 10-6M2 17l10 6 10-6"/></svg>
      <strong>Cost sensitivity</strong> <span>{model.rule.name}</span> <b>{open?"−":"+"}</b>
    </button>
    {#if open}
      <div class="body">
        <div class="plot">
          <header>
            {#if k>=0}
              <span>{stamp(surface.bars[k%surface.cols].time*1000)} · {amount} bps</span><b>{percent(surface.values[k])}</b>
            {:else}
              <span>Test bar → Net return ↑</span><span>0–100 bps per side ↗</span>
            {/if}
          </header>
          <div class="graph"><MarketScene {surface} index={k} inspect={i=>cursor=i} expanded/></div>
        </div>
        <aside>
          <small>Break-even cost per side</small>
          <strong>{!model.rule.turnover?"No trades":model.breakEven===null?"No positive margin":model.breakEven>100?"> 100 bps":model.breakEven.toFixed(2)+" bps"}</strong>
          <p>{!model.rule.turnover?"This rule stayed flat through the eligible bars.":model.breakEven===null?"Gross return was zero or negative before costs.":"The fee that would have erased the gross gain over this test window."} The surface shows the same decisions at 21 fee levels. Each row uses 5 bps more per side.</p>
          <div class="costs">
            {#each [0,5,10,25,50,100] as n}
              <button aria-pressed={cost===n} title={"Set strategy lab cost to "+n+" bps"} onclick={()=>cost=n}>{n}</button>
            {/each}
          </div>
          <p>Selected cost · {cost} bps per side</p>
        </aside>
      </div>
    {/if}
  </section>
{/if}
<style>
  section{border-top:1px solid var(--color-border-default);}
  button{color:var(--color-text-primary);background:none;border:none;cursor:pointer;font-size:12px;}
  .head,header,.costs{display:flex;align-items:center;gap:10px;}
  .head{width:100%;padding:13px 18px;}
  .head svg,.head b,header b{color:var(--color-brand-primary);}
  .head strong{font-size:14px;font-weight:600;}
  .head b{margin-left:auto;font-size:17px;}
  .head span,header,small,p{color:var(--color-text-secondary);}
  .body{display:grid; grid-template-columns:minmax(0,1fr) minmax(303px,32%);border-top:1px solid var(--color-border-default);}
  .plot{background:radial-gradient(ellipse at 55% 60%,var(--color-brand-primary-soft),transparent 74%);display:flex;flex-direction:column;}
  header{font:11px var(--font-mono);justify-content:space-between;padding:13px 18px 0;}
  .graph{position:relative;flex:1;min-height:214px;}
  aside{padding:22px 18px;border-left:1px solid var(--color-border-default);}
  small{font:10.5px var(--font-mono);text-transform:uppercase;letter-spacing:.08em;}
  aside strong{display:block;margin:8px 0; font-size:24px;font-weight:500;letter-spacing:-.025em;}
  p{font-size:12px;line-height:1.5;}
  .costs{gap:5px;}
  .costs button{flex:1;padding:5px;border:1px solid var(--color-border-default);border-radius:5px;}
  .costs button:hover,.costs button[aria-pressed=true]{color:var(--color-brand-primary);background:var(--color-brand-primary-soft);}
  @media(max-width:835px){.body{display:block;}.graph{min-height:185px;}aside{border-left:0;border-top:1px solid var(--color-border-default);}header{font-size:10px;}}
</style>
