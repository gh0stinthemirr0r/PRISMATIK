<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import {onDestroy} from "svelte";
  import {instruments,stamp} from "$lib/markets";
  import {webReports} from "$lib/references";
  import {webLifetime,webPrompt,type WebReport} from "$lib/webResearch";
  import {type Effort,effortHeaders} from "$lib/modelChoice";
  import type {AssistantStatus} from "$lib/lessons";
  import {tabNonce} from "$lib/localTab";
  import {selected} from "$lib/selection";
  import {paperErrors} from "$lib/paper";
  import WebSummary from "./WebSummary.svelte";
  import ModelSelector from "./ModelSelector.svelte";
  let {symbol,now,status,pick,connect}:{symbol:string;now:number;status?:AssistantStatus;pick:(s:string)=>void;connect:()=>void}=$props();
  let model=$state(0),effort=$state<Effort>("default"),busy=$state(false),consent=$state(""),error=$state("");
  const key=$derived(JSON.stringify([symbol,model,effort,status?.expires]));
  const linked=$derived(status?.state==="connected"&&!!status.models?.[model]&&now<(status.expires??0));
  const report=$derived($webReports[symbol]);
  const lifetime=new AbortController();
  onDestroy(()=>lifetime.abort());
  async function search(){
    if(!linked||consent!==key||busy)return;
    const asset=symbol;
    busy=true;error="";consent="";
    try{
      const r=await terminalFetch("/__research/"+asset+"/"+model,{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
        signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(65000)]),
        headers:{"X-Prismatik-Tab":tabNonce(),"X-Prismatik-Share":"web-research-v1",...effortHeaders(effort)}});
      const value=await r.json();
      if(!r.ok||value.error||value.symbol!==asset)throw Error(value.error??"incomplete");
      webReports.update(rows=>({...rows,[asset]:value as WebReport}));
    }catch(e){
      const code=e instanceof Error?e.message:"";
      error=code==="busy"?"Wait five seconds after another model request.":code==="incomplete"?
        "Search did not return a complete cited report. No new evidence was added.":
        ["limit","models","expired"].includes(code)?paperErrors[code]:"Search unavailable. Check model and workspace access. No new evidence was added.";
    }finally{busy=false;}
  }
</script>
<div class="research">
  <div class="controls">
    <select aria-label="Research instrument" disabled={busy} value={symbol} onchange={e=>{pick(e.currentTarget.value);error="";}}>
      {#each instruments as a}<option value={a.symbol}>{a.symbol} · {a.name}</option>{/each}
    </select>
    <button disabled={busy} onclick={connect}>{linked?"Manage":"Connect ChatGPT"}</button>
  </div>
  <p>Search the past 24 hours for {symbol}. Compare reports with original announcements and check for event risk.</p>
  {#if linked&&status}
    <ModelSelector {status} bind:model bind:effort task="analysis" disabled={busy}/>
  {/if}
  <details><summary>Exact search request</summary><pre>{webPrompt(symbol)}</pre></details>
  {#if linked}
    <label><input type="checkbox" checked={consent===key} disabled={busy} onchange={e=>consent=e.currentTarget.checked?key:""}/>
      Send this public instrument and request to OpenAI for web search. Search providers may receive queries. Plan usage applies.</label>
  {/if}
  <button class="run" onclick={search} disabled={busy||!linked||consent!==key}>{busy?"Checking sources…":"Search & compare sources"}</button>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if report}
    <WebSummary {report}/>
    {#if now>=report.observedAt+webLifetime}
      <p>Expired for paper review. Run a fresh search.</p>
    {:else}
      <p>Used in {symbol} news scans until {stamp(report.observedAt+webLifetime).slice(11)}. A separate scan and human approval are required.</p>
      <a href={"/workspace?market="+instruments.find(a=>a.symbol===symbol)?.market+"&asset="+symbol+"&interval="+$selected.interval+"&view=paper"}>Open {symbol} paper desk →</a>
    {/if}
  {/if}
</div>
<style>
  .research{display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr);color:var(--color-text-secondary);font:13px/1.5 var(--font-sans)}
  .controls,label{display:flex;gap:8px;align-items:flex-start}
  .controls select{flex:1}
  label{font-size:12px}
  input{margin-top:3px;accent-color:var(--color-brand-primary)}
  button,select{min-width:0;background:var(--color-surface-0);font-size:12px;color:var(--color-text-primary);border:1px solid var(--color-border-default);border-radius:7px;padding:8px;cursor:pointer}
  button.run{background:var(--color-brand-primary-soft);color:var(--color-brand-primary);border-color:currentColor;font-weight:600}
  button:disabled{opacity:.55;cursor:default}
  p{margin:0}
  a,summary{color:var(--color-brand-primary);cursor:pointer}
  pre{font:11px/1.5 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere}
  [role=alert]{color:var(--color-warning)}
</style>
