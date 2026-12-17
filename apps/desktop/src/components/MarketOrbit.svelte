<script lang="ts">
  import {onMount} from "svelte";
  import {PrismMark} from "@prismatik/ui";
  import {change,percent,usd,type Asset} from "$lib/markets";
  import type {Observation} from "$lib/intelligence";
  import AssetMark from "./AssetMark.svelte";
  let {assets,tape,focus,pick}:{assets:Asset[];tape:Observation[];focus:string;pick:(s:string)=>void}=$props();
  let canvas=$state<HTMLCanvasElement>();
  let ready=$state(false);
  const angle=(index:number)=>-Math.PI/2+index*Math.PI*2/assets.length;
  const selected=$derived(assets.findIndex(a=>a.symbol===focus));
  onMount(()=>{
    let cleanup:(()=>void)|undefined;
    let mounted=true;
    import("$lib/prismOrbit").then(m=>{
      if(mounted&&canvas){
        cleanup=m.renderOrbit(canvas);
        ready=!!cleanup;
      }
    }).catch(()=>{ready=false;});
    return ()=>{mounted=false;cleanup?.();};
  });
</script>
<div class="orbit">
  <canvas bind:this={canvas} data-rail={selected<0?undefined:angle(selected)} aria-hidden="true"></canvas>
  {#if !ready}<div class="fallback" aria-hidden="true"><PrismMark/></div>{/if}
  <div class="grid" aria-hidden="true"></div>
  {#each assets as a,i (a.symbol)}
    {@const theta=angle(i)}
    {@const quote=tape.find(item=>item.symbol===a.symbol)?.quote}
    <button style:left={50+Math.cos(theta)*39.7+"%"} style:top={50+Math.sin(theta)*38.3+"%"}
      aria-label={"Focus "+a.name+(quote?", "+usd(quote.price):", waiting for quote")}
      title={a.name+(quote?" · "+usd(quote.price)+" · "+percent(change(quote)):" · No fresh quote")}
      aria-pressed={focus===a.symbol} onclick={()=>pick(a.symbol)}>
      <AssetMark symbol={a.symbol} size={22}/>
      <span>{a.symbol}
        {#if quote}<small class:up={change(quote)>=0}>{percent(change(quote))}</small>{/if}
      </span>
    </button>
  {/each}
</div>
<style>
  .orbit{position:relative;isolation:isolate;flex:1;min-height:clamp(288px,35vh,460px);overflow:hidden;
    background:radial-gradient(ellipse at 48% 50%,color-mix(in srgb,var(--light-split) calc(9% * var(--light-power)),transparent),transparent 72%),color-mix(in srgb,var(--color-surface-0) 76%,transparent)}
  canvas,.grid{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
  .grid{opacity:.25;z-index:-1;background-image:linear-gradient(90deg,var(--color-border-default) 1px,transparent 1px),linear-gradient(var(--color-border-default) 1px,transparent 1px);background-size:32px 32px;mask-image:radial-gradient(ellipse,#000,transparent 86%)}
  button{position:absolute;transform:translate(-50%,-50%);border-radius:9px;border:1px solid color-mix(in srgb,var(--light-ray) 20%,var(--color-border-default));background:color-mix(in srgb,var(--color-surface-solid) 86%,transparent);color:var(--color-text-primary);display:flex;align-items:center;gap:7px;font:550 12px var(--font-mono);padding:6px 10px 6px 7px;box-shadow:0 2px 12px #0002;cursor:pointer}
  button:hover,button[aria-pressed=true]{border-color:var(--light-ray);background:color-mix(in srgb,var(--light-ray) 12%,var(--color-surface-solid));box-shadow:0 0 20px color-mix(in srgb,var(--light-ray) calc(28% * var(--light-power)),transparent),inset 0 0 10px color-mix(in srgb,var(--light-ray) calc(13% * var(--light-power)),transparent)}
  button:focus-visible{outline:2px solid var(--light-core);outline-offset:2px}
  small{display:block;color:var(--color-down);font:10px var(--font-mono)}
  .up{color:var(--color-up)}
  .fallback{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none}
  .fallback :global(.prism){--side:clamp(64px,22cqi,144px)}
  @container (max-width:540px){
    button{font-size:10px;padding:4px;gap:3px}
    button :global(svg){width:16px;height:16px}
    small{display:none}
  }
  @container (max-width:384px){button{flex-direction:column;gap:1px;min-width:38px;padding:3px}button :global(svg){width:20px;height:20px}}
</style>
