<script lang="ts">
  import { compact, percent, stamp, usd, type Snapshot } from "$lib/markets";
  let {data,external,inspect,map=false}:{
    data:Snapshot;external:number|null;inspect:(time:number|null)=>void;map?:boolean
  }=$props();
  const bars=$derived(data.bars.slice(map?-60:-7));
  const shown=$derived(map?bars:[...bars].reverse());
  const returns=$derived(shown.map(b=>100*(b.close/b.open-1)));
  const limit=$derived(Math.max(.00001,...returns.map(Math.abs)));
  const index=$derived(shown.findIndex(b=>b.time===external));
  const timeLabel=(t:number)=>stamp(t*1000).slice(data.interval===60?5:11,16);
  let volume=$state(false);
  let held=$state<number|null>(null);
  let cursor=$state(0);
  function move(e: KeyboardEvent,i:number){
    if(e.key==="Escape"){ clear();return; }
    const last=shown.length-1;
    const keys:Record<string,number>={ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-12,ArrowDown:i+12,Home:0,End:last};
    if(!Object.hasOwn(keys,e.key))return;
    e.preventDefault();
    cursor=Math.min(last,Math.max(0,keys[e.key]));
    const cells=(e.currentTarget as HTMLButtonElement).parentElement?.children;
    (cells?.[cursor] as HTMLButtonElement | undefined)?.focus();
  }
  function preview(time:number|null){if(held===null)inspect(time);}
  function pin(t:number){held=held===t?null:t;inspect(held);}
  function clear(){held=null;inspect(null);}
  $effect(()=>{ if(held!==null&&!shown.some(b=>b.time===held))clear(); });
</script>
<section>
  <header>
    <h2>{map?"Return map":"Recent bars"}</h2>
    {#if held}
      <button class="mode" onclick={clear}>Unpin ×</button>
    {:else if map}
      <span>{data.interval===60?"1h":data.interval+"m"} · {shown.length} bars</span>
    {:else}
      <button class="mode" onclick={()=>volume=!volume} title="Switch between change and volume">{volume?"Volume":"Change"} ⇅</button>
    {/if}
  </header>
  {#if map}
    <div class="heat">
      <div class="description">
        {#if index>=0}<span>{stamp(shown[index].time*1000).slice(5,16)} UTC</span><b class:up={returns[index]>0} class:down={returns[index]<0}>{percent(returns[index])}</b>
        {:else}<span>Open to close</span><span>Oldest → newest</span>{/if}
      </div>
      <div class="tiles">
        {#each shown as bar,i (bar.time)}
          <button class="cell" class:up={returns[i]>0} class:down={returns[i]<0} class:active={index===i}
            aria-pressed={held===bar.time} title={stamp(bar.time*1000)+" · "+percent(returns[i])}
            aria-label={stamp(bar.time*1000)+" return "+percent(returns[i])}
            style:--level={18+82*Math.sqrt(Math.abs(returns[i])/limit)+"%"}
            onpointerenter={()=>preview(bar.time)} onpointerleave={()=>preview(null)}
            tabindex={i===Math.min(cursor,shown.length-1)?0:-1}
            onfocus={()=>{cursor=i;preview(bar.time);}} onblur={clear} onclick={()=>pin(bar.time)}
            onkeydown={e=>move(e,i)}></button>
        {/each}
      </div>
      <div class="scale"><span>{percent(-limit)}</span><i></i><span>{percent(limit)}</span></div>
    </div>
  {:else}
    <div class="labels"><span>UTC</span><span>Close</span><span>{volume?"Volume":"Δ %"}</span></div>
    <div class="table">
      {#each shown as bar,i (bar.time)}
        <button class="entry" class:active={index===i} aria-pressed={held===bar.time} title={stamp(bar.time*1000)}
          onpointerenter={()=>preview(bar.time)} onpointerleave={()=>preview(null)} onfocus={()=>preview(bar.time)}
          onblur={clear} onclick={()=>pin(bar.time)} onkeydown={e=>{if(e.key==="Escape")clear();}}>
          <time>{timeLabel(bar.time)}</time>
          <span>{usd(bar.close)}</span>
          <b class:up={!volume&&returns[i]>0} class:down={!volume&&returns[i]<0}>{volume?compact(bar.volume):percent(returns[i])}</b>
        </button>
      {/each}
    </div>
  {/if}
</section>
<style>
  section {height:100%;display:flex;flex-direction:column;container-type:inline-size;}
  header,.description,.scale {display:flex;align-items:center;justify-content:space-between;}
  header {min-height:41px;border-bottom:1px solid var(--color-border-default);padding:0 14px;}
  header span,.labels,.description,.scale {font:10.5px var(--font-mono);color:var(--color-text-tertiary);}
  h2 {margin:0;font-size:14px;font-weight:600;letter-spacing:-.02em;}
  button {cursor:pointer;border:0;color:inherit;background:none;padding:0;}
  .mode {font:11px var(--font-sans);color:var(--color-text-secondary);padding:4px 6px;border-radius:4px;border:1px solid var(--color-border-default);}
  .mode:hover {color:var(--color-brand-primary);}
  .labels,.entry {display:grid;grid-template-columns:1fr 1.3fr 1fr;align-items:center;text-align:right;padding:0 14px;}
  .labels {text-transform:uppercase;letter-spacing:.05em;height:24px;}
  .labels span:first-child,time {text-align:left;}
  .table {flex:1;display:grid;grid-template-rows:repeat(7,minmax(18px,1fr));padding-bottom:6px;}
  .entry {font:11.5px var(--font-mono);width:100%;}
  .entry time {color:var(--color-text-secondary);font-size:11px;}
  .entry.active,.entry:hover {background:var(--color-brand-primary-soft);}
  b{font-weight:500;}
  .up{color:var(--color-up);}
  .down{color:var(--color-down);}
  .heat {flex:1;display:flex;flex-direction:column;padding:12px 14px;gap:11px;}
  .tiles {display:grid;flex:1;grid-template-columns:repeat(12,1fr);grid-template-rows:repeat(5,minmax(15px,1fr));gap:3px;}
  .cell {border-radius:3px;background:color-mix(in srgb,currentColor var(--level),var(--color-surface-2));}
  .cell.active,.cell:hover {outline:1.5px solid var(--color-text-primary);outline-offset:1px;}
  .scale {gap:10px;}
  .scale i {flex:1; height:5px; border-radius:3px; background:linear-gradient(90deg,var(--color-down),var(--color-surface-3),var(--color-up));}
  @container(max-width:275px){.entry time,.entry{font-size:10px;}.entry,.labels{padding:0 9px;}.description{font-size:10px;}}
</style>
