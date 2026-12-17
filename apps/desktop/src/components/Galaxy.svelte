<script lang="ts">
  import { onMount } from "svelte";
  import type { Observation } from "$lib/intelligence";
  import { orbits } from "$lib/orbits";
  let {tape,symbol,pick}:{tape:Observation[];symbol:string;pick:(s:string)=>void}=$props();
  let host:HTMLDivElement;
  let model=$state.raw<ReturnType<typeof import("$lib/galaxy").galaxy>>();
  let angle=$state(-.52);
  const nodes=$derived(orbits(tape,symbol,angle));
  let drag:number|null=null;
  onMount(()=>{
    let cancelled=false;
    void import("$lib/galaxy").then(({galaxy})=>{if(!cancelled)model=galaxy(host);}).catch(()=>{});
    return ()=>{cancelled=true;model?.dispose();};
  });
  let key="";
  $effect(()=>{
    const next=JSON.stringify(nodes);
    if(model&&next!==key){key=next;model.build(nodes);}
  });
</script>
<div class="galaxy" class:fallback={!model}>
  <div class="host" bind:this={host} role="presentation"
    onpointerdown={e=>{drag=e.clientX;e.currentTarget.setPointerCapture(e.pointerId);}}
    onpointermove={e=>{if(drag!==null){angle+=(e.clientX-drag)/130;drag=e.clientX;}}}
    onlostpointercapture={()=>drag=null}></div>
  {#each nodes as node,i (node.symbol)}
    <button style:left={50+node.x+"%"} style:top={50+node.y+"%"} aria-pressed={!i}
      title={node.corr?node.corr.n+" paired returns":"Select as center"} onclick={()=>pick(node.symbol)}>
      <span class:up={node.positive}></span>
      <b>{node.symbol} <small>{!i?"":node.corr?node.corr.r.toFixed(2):"—"}</small></b>
    </button>
  {/each}
  <div class="turn"><button aria-label="Rotate left" onclick={()=>angle-=.2}>←</button><button aria-label="Rotate right" onclick={()=>angle+=.2}>→</button></div>
</div>
<style>
  .galaxy{height:100%;position:relative;isolation:isolate;background:radial-gradient(ellipse at center,var(--color-brand-primary-soft),transparent 70%)}
  .host{position:absolute;inset:0;touch-action:pan-y;cursor:grab}
  .galaxy>button{position:absolute;transform:translate(-50%,-50%);padding:0;display:grid;place-items:center;width:40px;height:40px}
  button{cursor:pointer;background:transparent;color:var(--color-text-primary);border:none}
  span{width:22px;height:22px;color:var(--color-down);border-radius:50%;box-shadow:0 0 20px color-mix(in srgb,currentColor 55%,transparent)}
  span.up{color:var(--color-up)}
  .fallback span{background:currentColor}
  [aria-pressed=true] span{width:36px;height:36px;outline:1px solid currentColor;outline-offset:4px}
  b,.turn{position:absolute;background:var(--color-surface-solid);border:1px solid var(--color-border-default);border-radius:5px}
  b{white-space:nowrap;font:500 11px var(--font-mono);padding:2px 6px;top:90%}
  [aria-pressed=true] b{top:118%}
  button:hover b,small{color:var(--color-chart-secondary)}
  .turn{bottom:4px;right:8px}
  .turn button{padding:4px 7px}
  @media(max-width:600px){b{font-size:10px;padding:1px 2px}small{display:block}}
</style>
