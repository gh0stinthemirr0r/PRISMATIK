<script lang="ts">
  import { untrack } from "svelte";
  import { agents,metrics,type Agent } from "$lib/agentWatch";
  import { stamp,percent } from "$lib/markets";
  import type { DeskMonitor } from "$lib/monitor.svelte";
  import type { ScanRow } from "$lib/scanBoard";
  let {monitor,saved,rows,pick}:{monitor:DeskMonitor;saved:string[];rows:ScanRow[];pick:(s:string)=>void}=$props();
  const initial=untrack(()=>monitor.rules);
  const names=Object.keys(agents) as Agent[];
  let enabled=$state<Agent[]>([...initial.enabled]),volume=$state(initial.volume),range=$state(initial.range);
  let starred=$state(!!initial.watch);
  const valid=$derived([range,volume].every(n=>n>=1&&n<=10)&&(!starred||saved.length>0));
  const changed=$derived(volume!==monitor.rules.volume||range!==monitor.rules.range||
    JSON.stringify(enabled)!==JSON.stringify(monitor.rules.enabled)||
    JSON.stringify(starred?saved:null)!==JSON.stringify(monitor.rules.watch));
  const ratio=(v:number|null)=>v===null?"—":v.toFixed(2)+"×";
  function save(){
    if(valid)monitor.configure({volume,range,enabled:[...enabled],watch:starred?[...saved]:null});
  }
</script>
<div class="watch">
  <div>
    <h2>Monitoring agents</h2>
    <p>Local rules only. All agents are read-only. Applying changes starts a fresh comparison on the next sweep.</p>
    <div class="settings">
      {#each names as id}
        <label><input type="checkbox" bind:group={enabled} value={id}/>{agents[id]}</label>
      {/each}
    </div>
    <div class="inputs">
      <label>Volume multiple<input type="number" min="1" max="10" step=".1" bind:value={volume}/></label>
      <label>Range multiple<input type="number" min="1" max="10" step=".1" bind:value={range}/></label>
    </div>
    <div class="inputs">
      <label><input type="checkbox" bind:checked={starred}/>Starred only ({saved.length})</label>
      <button disabled={!valid||!changed} onclick={save}>Apply changes</button>
    </div>
    <p>{monitor.rules.enabled.length} enabled · {monitor.rules.watch?.join(", ")??"All connected instruments"} · {monitor.checkedAt?monitor.reviewed+" checked at "+stamp(monitor.checkedAt):"Waiting for observations"}</p>
    <details><summary>How these agents work</summary>
      <p>Opportunity checks majority changes with the scanner’s default limits. Exposure checks account blocks across all holdings. Volume and volatility compare the latest completed bar with the previous 20. Trend flags agreement across three return windows.</p>
      <p>Volume, range and trend log the first match and later transitions. Opportunity logs once per symbol, direction and bar. A watchlist applies the stars selected when you save. This log holds up to 80 results in tab memory while monitoring. Desktop alerts are optional.</p>
    </details>
  </div>
  <div>
    <h2>Evidence by horizon</h2>
    <div class="table">
      <div class="row"><small>Bars</small><small>1</small><small>5</small><small>20</small><small>Volume</small><small>Range</small></div>
      {#each rows as r}
        {@const data=r.signal&&r.data&&metrics(r.data,r.signal.closeAt)}
        <div class="row"><button onclick={()=>pick(r.symbol)}>{r.symbol}</button>
          {#if data}
            {#each data.moves as v}<span class:up={v>0} class:down={v<0}>{percent(v)}</span>{/each}
            <span>{ratio(data.volume)}</span><span>{ratio(data.range)}</span>
          {:else}<span class="reason">{r.reason}</span>{/if}
        </div>
      {/each}
    </div>
    <p>Returns use the latest completed close. Volume and high-to-low range use multiples of the preceding 20-bar average.</p>
  </div>
  <div>
    <h2>Activity · {monitor.findings.length}</h2>
    <div class="log">
      {#each monitor.findings as item}
        <details>
          <summary>{item.symbol} {item.title} <small>· {stamp(item.at).slice(11)}</small></summary>
          <p>{item.reason}</p>
          <small>{agents[item.agent]} · {stamp(item.at)}</small>
          {#if item.symbol}
            <p>{item.interval}m close · {stamp(item.bar)}</p>
            <a href={"/workspace?market="+rows.find(r=>r.symbol===item.symbol)?.asset.market+"&asset="+item.symbol+"&interval="+item.interval+"&view=scanner"}>Check current signal ↗</a>
            <code>Ticker {item.priceHash}</code><code>Bars {item.hash}</code>
          {/if}
          <code>Ledger {item.account}</code>
        </details>
      {:else}<p>Waiting for a matching observation. No orders are submitted by any agent.</p>{/each}
    </div>
  </div>
</div>
<style>
  .watch{display:grid;grid-template-columns:minmax(248px,.87fr) minmax(398px,1.4fr) minmax(235px,1fr);gap:18px;padding:15px 17px;background:var(--color-surface-1);border:1px solid var(--color-border-default);border-radius:10px;font-size:12px}
  h2{margin:0 0 10px;font-size:15px}p,small,label{color:var(--color-text-secondary);line-height:1.45}
  p{margin:8px 0}.settings,.inputs,.row,label{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
  .settings,.inputs{margin-top:12px;justify-content:space-between}
  input{margin:0;accent-color:var(--color-brand-primary)}
  .watch [type=checkbox]{width:15px;height:15px;min-height:0;margin:0}
  .inputs label:has([type=number]){flex:1;min-width:98px}
  input[type=number],button{padding:6px 8px;color:var(--color-text-primary);background:var(--color-surface-0);border:1px solid var(--color-border-default);border-radius:5px}
  input[type=number]{width:100%}button,a,summary{cursor:pointer;color:var(--color-brand-primary)}
  button:disabled{opacity:.6}button:hover{background:var(--color-brand-primary-soft)}
  .table{overflow:auto}
  .row{display:grid;grid-template-columns:repeat(6,minmax(56px,1fr));min-width:380px;font:11px var(--font-mono);padding:6px 0;text-align:right;border-bottom:1px solid var(--color-border-default)}
  .row small:first-child{text-align:left}.up{color:var(--color-up)}.down{color:var(--color-down)}
  .reason{grid-column:span 5;font:11px var(--font-sans);text-align:left;color:var(--color-text-secondary)}
  .log{max-height:280px;overflow:auto}.log details{padding:8px 2px;border-top:1px solid var(--color-border-default)}
  code{display:block;font:10px var(--font-mono);overflow-wrap:anywhere;color:var(--color-text-secondary);margin:5px 0}
  @media(max-width:1090px){.watch{grid-template-columns:1fr minmax(385px,1.25fr)}.watch>div:last-child{grid-column:span 2}}
  @media(max-width:760px){.watch{grid-template-columns:minmax(0,1fr)}.watch>div:last-child{grid-column:1}}
</style>
