<script lang="ts">
  import AssetMark from "./AssetMark.svelte";
  import { change, usd, percent, stamp, position, type Quote, type Asset } from "$lib/markets";
  let { assets, asset, quotes, saved, ephemeral, star, url }:{
    assets:Asset[]; asset:Asset;quotes:Quote[];saved:string[];ephemeral:boolean;
    star:(s:string)=>void;url:(s:string)=>string;
  }=$props();
  let savedOnly=$state(false);
  let sort=$state<"normal"|"up"|"down">("normal");
  const rows=$derived.by(()=>{
    const list=assets.filter(a=>!savedOnly||saved.includes(a.symbol)).map(item=>({item,q:quotes.find(q=>q.symbol===item.symbol)}));
    if(sort==="normal"||!quotes.length)return list;
    return list.sort((a,b)=>(sort==="up"?1:-1)*(change(a.q!)-change(b.q!)));
  });
  const stocks=$derived(asset.market==="stocks");
  const rising=$derived(quotes.filter(q=>change(q)>0).length);
  const falling=$derived(quotes.filter(q=>change(q)<0).length);
</script>

<section>
  <header><h2>Watchlist</h2>
    <div role="group" aria-label="Watchlist filter">
      <button aria-pressed={!savedOnly} onclick={()=>savedOnly=false}>All</button>
      <button aria-pressed={savedOnly} onclick={()=>savedOnly=true}>Saved</button>
    </div>
  </header>
  <div class="row labels">
    <span>Symbol</span>
    {#if quotes.length}
      <span class="range">{stocks?"Day":"24h"} range</span>
      <button title="Sort by change" aria-label="Sort by change" onclick={()=>sort=sort==="normal"?"down":sort==="down"?"up":"normal"}>Last / % {sort==="normal"?"⇅":sort==="up"?"↑":"↓"}</button>
    {:else}<span>Market</span>{/if}
  </div>
  <div class="list">
    {#each rows as {item,q} (item.symbol)}
      <div class="row" class:current={asset.symbol===item.symbol}>
        <a href={url(item.symbol)} data-sveltekit-noscroll aria-current={asset.symbol===item.symbol?"true":undefined}>
          <AssetMark symbol={item.symbol} size={27}/>
          <div class="label">
            <b>{item.symbol}</b>
            <small>{item.name}</small>
            {#if q?.eventTime}<time title={stamp(q.eventTime)}>{stamp(q.eventTime).slice(5,16)} UTC</time>{/if}
          </div>
          {#if q}
            <div class="range" title={usd(q.low)+" – "+usd(q.high)}>
              <i style:left={position(q)+"%"}></i>
              <em style:left={position({...q,price:q.open})+"%"}></em>
            </div>
            <div class="nums">
              <span>{usd(q.price)}</span>
              <small class:down={change(q)<0} class:up={change(q)>0}>{percent(change(q))}</small>
            </div>
          {:else}
            <small class="venue">{stocks?"IEX":"USD spot"}</small>
          {/if}
        </a>
        <button class="star" aria-label={"Save "+item.symbol} aria-pressed={saved.includes(item.symbol)} onclick={()=>star(item.symbol)}>
          <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.8 6.5 1-4.7 4.5 1.1 6.5-5.7-3-5.7 3 1.1-6.5-4.7-4.5 6.5-1Z"/></svg>
        </button>
      </div>
    {:else}
      <p>Star a symbol to keep it here.</p>
    {/each}
  </div>
  {#if ephemeral}<p>Favorites will reset when you leave the desk.</p>{/if}
  {#if quotes.length}
    <div class="breadth">
      <div><b>Breadth</b><small>vs {stocks?"daily open":"00:00 UTC"}</small></div>
      <div class="meter">
        {#each quotes.slice().sort((a,b)=>change(b)-change(a)) as q}
          <a class:down={change(q)<0} class:up={change(q)>0} href={url(q.symbol)} data-sveltekit-noscroll title={q.symbol+" "+percent(change(q))} aria-label={q.symbol+" "+percent(change(q))}></a>
        {/each}
      </div>
      <div><small class="up">↑ {rising} up</small><small>{quotes.length-rising-falling} flat</small><small class="down">↓ {falling} down</small></div>
    </div>
  {:else}
    <p>{stocks?"IEX is one US exchange. Quotes and volume can differ from consolidated data.":"Choose a USD pair to inspect its market history."}</p>
  {/if}
</section>
<style>
  section {container-type:inline-size;display:flex;flex-direction:column;height:100%;}
  header,header div,.row,.row a,.breadth div { display:flex;align-items:center; }
  header,.labels,.breadth div {justify-content:space-between;}
  header {padding:0 13px 0 15px; min-height:41px; border-bottom:1px solid var(--color-border-default);}
  h2 {font-size:14px; font-weight:600; margin:0; letter-spacing:-.02em;}
  a,button {color:inherit;cursor:pointer;text-decoration:none;}
  button {border:0; background:none; color:var(--color-text-secondary);padding:0;}
  header button {font-size:11px;padding:5px 9px;border-radius:4px;font-weight:500;}
  header button[aria-pressed=true]{background:var(--color-brand-primary-soft);color:var(--color-brand-primary);}
  .labels,.labels button {font:10px var(--font-mono); text-transform:uppercase;color:var(--color-text-tertiary); letter-spacing:.055em;}
  .labels {padding:8px 35px 8px 15px;}
  .labels .range{margin-left:26px;}
  button:hover,.labels button:hover{color:var(--color-brand-primary);}
  .list {flex:1;display:flex; flex-direction:column;}
  .list .row {flex:1; min-height:50px; border-top:1px solid var(--color-border-default);}
  .list .row:hover {background:var(--color-surface-2);}
  .current {box-shadow:inset 2px 0 var(--color-brand-primary);background:linear-gradient(90deg,var(--color-brand-primary-soft),transparent);}
  .row a {flex:1;align-self:stretch;gap:10px;padding:7px 0 7px 15px;}
  .row a:focus-visible {outline-offset:-3px;}
  .label{flex:0 0 65px;}
  b{font-size:13px;font-weight:600;}
  small,time {font-size:11px; color:var(--color-text-tertiary);display:block;}
  time {font:9px var(--font-mono);white-space:nowrap;margin-top:2px;}
  .label:has(time){flex-basis:92px;}
  .nums,.venue {margin-left:auto;text-align:right;}
  .nums {min-width:77px;}
  .nums span,.nums small {font:500 12px var(--font-mono);}
  .nums small {margin-top:2px;}
  .list .range { position:relative; flex:1; margin:0 6px; height:4px; border-radius:3px; background:linear-gradient(90deg,var(--color-down),var(--color-chart-accent),var(--color-up));}
  .range i,.range em{position:absolute; transform:translateX(-50%); background:var(--color-text-primary);}
  .range i {z-index:1;width:7px;height:7px;top:-1.5px; border-radius:50%;box-shadow:0 0 0 1.5px var(--color-surface-1);}
  .range em{height:10px;top:-3px;width:1px;opacity:.67;}
  .star{padding:10px;color:var(--color-text-tertiary);}
  .star svg{stroke:currentColor;stroke-width:1.6;fill:none;stroke-linejoin:round;}
  .star[aria-pressed=true] svg {fill:var(--color-warning);stroke:var(--color-warning);}
  .breadth,p { margin:0; padding:12px 15px; border-top:1px solid var(--color-border-default); }
  p{font-size:12px;color:var(--color-text-secondary);line-height:1.5;}
  .breadth b {font-size:12px;}
  .meter {gap:3px;margin:8px 0;}
  .meter a {flex:1;border-radius:2px;height:6px;background:currentColor;}
  .meter a:hover{outline:1px solid var(--color-text-primary);outline-offset:1px;}
  .up{color:var(--color-up);}
  .down{color:var(--color-down);}
  @media(min-width:961px) and (max-height:775px){.list .row{min-height:42px;} .row a{padding-block:4px;} .breadth{padding-block:8px;} .meter{margin-block:5px;} }
  @container(max-width:305px){.range{display:none;}.row a{gap:6px;padding-left:9px;}}
</style>
