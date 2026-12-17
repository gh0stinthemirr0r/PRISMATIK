<script lang="ts">
  import {onMount} from "svelte";
  import type {Surface} from "$lib/surface";
  let { surface=null, index=-1, inspect, expanded=false }:{
    surface?:Surface|null;index?:number;inspect?:(index:number)=>void;expanded?:boolean
  }=$props();
  let host:HTMLDivElement;
  let scene=$state.raw<ReturnType<typeof import("$lib/marketScene").createMarketScene>>();
  let failed=$state(false);
  let drag:{x:number;y:number;id:number}|null=null;
  onMount(()=>{
    let stopped=false;
    void import("$lib/marketScene").then(({createMarketScene})=>{
      if(!stopped)scene=createMarketScene(host);
    }).catch(()=>failed=true);
    return ()=>{stopped=true;scene?.dispose();};
  });
  $effect(()=>{scene?.build(surface);});
  $effect(()=>{scene?.highlight(index);});
  function move(e:PointerEvent){
    if(!surface||!scene)return;
    if(drag && drag.id===e.pointerId){
      scene.rotate(e.clientX-drag.x,e.clientY-drag.y);
      drag.x=e.clientX;drag.y=e.clientY;
      return;
    }
    const {left,top}=host.getBoundingClientRect();
    inspect?.(scene.pick(e.clientX-left,e.clientY-top));
  }
  function start(e:PointerEvent){
    if(!surface||e.button!==0)return;
    move(e);
    host.setPointerCapture(e.pointerId);
    drag={x:e.clientX,y:e.clientY,id:e.pointerId};
  }
  function keys(e:KeyboardEvent){
    if(!surface)return;
    const {cols,values}=surface;
    const stride:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:cols,ArrowDown:-cols};
    if(e.key==="Home"){scene?.reset();inspect?.(-1);}
    else if(Object.hasOwn(stride,e.key)){
      if(e.shiftKey)scene?.rotate(e.key==="ArrowLeft"?-12:e.key==="ArrowRight"?12:0,e.key==="ArrowUp"?12:e.key==="ArrowDown"?-12:0);
      else inspect?.(Math.max(0,Math.min(values.length-1,(index<0?cols-1:index)+stride[e.key])));
    }else return;
    e.preventDefault();
  }
</script>

<div class="scene" class:active={!!surface} bind:this={host}
  role="slider" aria-hidden={!surface} aria-label="3D surface. Arrow keys inspect, Shift and arrows rotate, Home resets."
  aria-valuemin="0" aria-valuemax={(surface?.values.length??1)-1} aria-valuenow={Math.max(0,index)}
  tabindex={surface?0:undefined} onpointermove={move} onpointerdown={start}
  onpointerup={()=>drag=null} onlostpointercapture={()=>drag=null} onpointercancel={()=>drag=null}
  onpointerleave={()=>{if(!drag)inspect?.(-1);}} onblur={()=>inspect?.(-1)} onkeydown={keys} ondblclick={()=>scene?.reset()}>
</div>
{#if failed && surface}
  <p>3D unavailable. Open the price chart for individual bars.</p>
{:else if surface}
  <div class="actions">
    {#if expanded}
      <button aria-label="Zoom into surface" onclick={()=>scene?.zoomBy(.15)}>+</button>
      <button aria-label="Zoom out of surface" onclick={()=>scene?.zoomBy(-.15)}>−</button>
    {/if}
    <button aria-label="Reset 3D rotation" title="Reset 3D view" onclick={()=>scene?.reset()}>⟳</button>
  </div>
{/if}
<style>
  .scene { position:absolute; inset:0; overflow:hidden; outline-offset:-2px; pointer-events:none; }
  .active { cursor:grab; touch-action:pan-y; pointer-events:auto; }
  .active:active {cursor:grabbing;}
  .scene :global(canvas) { width:100%; height:100%; display:block; }
  .actions { position:absolute; right:9px; bottom:6px; display:flex; gap:3px; }
  button { cursor:pointer; font-size:15px; display:grid; place-items:center; width:26px; height:26px; background:var(--color-surface-solid); color:var(--color-text-secondary); border:1px solid var(--color-border-default); border-radius:5px; }
  button:hover {color:var(--color-brand-primary);}
  p { padding:18px; font-size:12px; color:var(--color-text-secondary); }
</style>
