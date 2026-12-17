<script lang="ts">
  import { onDestroy, tick,untrack } from "svelte";
  import WebResearch from "./WebResearch.svelte";
  import ModelSelector from "./ModelSelector.svelte";
  import {type Effort} from "$lib/modelChoice";
  import { change,percent,stamp } from "$lib/markets";
  import { correlate,intent,type Observation,type Portfolio } from "$lib/intelligence";
  import { rankQueue,type ScanRow } from "$lib/scanBoard";
  import { dollars, paperErrors } from "$lib/paper";
  import { coachRequest } from "$lib/localTab";
  import { briefingPrompt, voteCode } from "$lib/brief";
  import type { AssistantStatus } from "$lib/lessons";
  import Assistant from "./Assistant.svelte";
  let {tape,rows,symbol,book,pick,replay,now}:{tape:Observation[];rows:ScanRow[];symbol:string;book:Portfolio|null;
    pick:(s:string)=>void;replay:boolean;now:number}=$props();
  let question=$state(""),topic=$state("brief");
  let mode=$state("Local rules");
  let effort=$state<Effort>("default");
  let panel=$state<HTMLElement>();
  export function openWeb(){
    untrack(()=>{mode="Web research";void connect();});
    void tick().then(()=>panel?.scrollIntoView({block:"nearest"}));
  }
  let assistant=$state.raw<Assistant>(),status=$state.raw<AssistantStatus>(),model=$state(0);
  let answer=$state(""),descriptor=$state(""),busy=$state(false),error=$state("");
  const selection=$derived(tape.find(t=>t.symbol===symbol));
  const row=$derived(rows.find(r=>r.symbol===selection?.symbol));
  const code=$derived(voteCode(row?.signal));
  const queue=$derived(rankQueue(rows));
  const chips=[["brief","Brief"],["signal","Why?"],["volume","Volume"],["correlation","Correlation"],["risk","Risk"],["source","Feeds"]];
  const scope=new AbortController();
  onDestroy(()=>scope.abort());
  async function connect(){
    try{status=await coachRequest("status",scope.signal);model=0;effort="default";error="";}
    catch{error="Local AI connector unavailable.";}
  }
  async function ask(){
    if(!code||!row?.signal||row.signal.expiresAt<=Date.now()||replay||busy)return;
    answer="";error="";busy=true;
    descriptor=row.symbol+" · "+stamp(row.signal.closeAt)+" · "+status?.models?.[model];
    try{
      const result=await coachRequest("brief/"+model+"/"+code,AbortSignal.any([scope.signal,AbortSignal.timeout(65000)]),effort);
      if(typeof result.text!=="string")throw Error("incomplete");
      answer=result.text;
    }catch(e){error=e instanceof Error&&Object.hasOwn(paperErrors,e.message)?paperErrors[e.message]:"Check the model connection.";}
    finally{busy=false;}
  }
  function submit(e:SubmitEvent){
    e.preventDefault();
    const result=intent(question);
    if(result.symbol)pick(result.symbol);
    if(!replay&&/\b(news|research|articles?|headlines?)\b/i.test(question)){
      question="";openWeb();return;
    }
    topic=result.topic;
    question="";
  }
  const reply=$derived.by(()=>{
    if(topic==="unknown")return "I can inspect market breadth, signals, volume, correlations, positions or feed age. Try asking why a symbol is waiting.";
    if(topic==="risk")return !book?"Waiting for a verified account.":!book.rows.length?"No open paper positions. All simulated capital is in cash.":
      book.exposure===null?"At least one open position has no fresh mark. Portfolio totals are withheld.":
      book.rows.length+" positions · "+dollars(book.exposure)+" gross exposure · "+dollars(book.open!)+" unrealized before selling costs.";
    if(!tape.length)return "Connect Kraken or Alpaca IEX for market signals. You can research "+symbol+" on the web with ChatGPT even while quotes are offline.";
    if(!selection&&["signal","source","correlation"].includes(topic))return "Waiting for a fresh "+symbol+" quote.";
    if(topic==="correlation"){
      if(!selection)return "Select a quoted instrument.";
      const match=tape.filter(t=>t!==selection).map(t=>({symbol:t.symbol,value:correlate(t,selection)}))
        .sort((a,b)=>Math.abs(b.value?.r??0)-Math.abs(a.value?.r??0)).find(p=>p.value);
      return match?.value?selection.symbol+" moves most closely with "+match.symbol+" by absolute correlation. Pearson r = "+match.value.r.toFixed(2)+" over "+match.value.n+" matching returns. This can change.":"Need 12 matching returns with variation on both sides.";
    }
    if(topic==="signal")return symbol+" · "+(row?.reason??"Waiting for the next signal window.");
    if(topic==="source"&&selection)return selection.origin.provider+" · "+selection.symbol+" · "+stamp(selection.at)+(selection.market==="crypto"?" observation. Kraken provides no ticker trade time.":" latest IEX trade.");
    if(topic==="volume"){
      const first=tape.filter(t=>t.activity!==null).sort((a,b)=>b.activity!-a.activity!)[0];
      return first?first.symbol+" has the highest relative volume at "+first.activity!.toFixed(2)+"× its prior 20-bar mean. Compares completed bars, without time-of-day adjustment.":"Waiting for 21 completed bars with volume.";
    }
    const leader=tape.slice().sort((a,b)=>change(b.quote)-change(a.quote))[0];
    return tape.filter(t=>change(t.quote)>0).length+" of "+tape.length+" quoted instruments are above their session open. "+leader.symbol+" leads at "+percent(change(leader.quote))+". "+
      (queue.length===1?"One majority signal passes the default scanner limits.":queue.length?queue.length+" majority signals pass the default scanner limits.":"No majority signals currently pass the default scanner limits.");
  });
</script>
<Assistant bind:this={assistant} accountOnly copilot onClose={connect}/>
<div class="copilot" bind:this={panel}>
  <header><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 2 2.6 7.4L21 12l-7.4 2.6L11 22l-2.6-7.4L1 12l7.4-2.6Z"/><path d="M20 1v6m-3-3h6"/></svg>
    <h2>Copilot</h2>
    <small class="symbol">{symbol}</small>
  </header>
  <div class="modes" role="group" aria-label="Copilot mode">
    {#each ["Local rules","OpenAI brief","Web research"] as tab}
      <button aria-pressed={mode===tab} disabled={busy||(replay&&tab!=="Local rules")} onclick={()=>{mode=tab;if(tab!=="Local rules")void connect();}}>{tab}</button>
    {/each}
  </div>
  {#if mode==="Local rules"||replay}
    <div class="wave" aria-hidden="true">
      <svg viewBox="0 0 360 72" preserveAspectRatio="none">
        {#each Array(27) as _,i}
          <path d={"M-4 "+(31+i*.5)+" C 57 "+(14+i)+" 82 "+(80-i*2)+" 126 35 S 168 "+(-42+i*4.4)+" 198 34 S 237 "+(76-i*2.2)+" 276 35 S 325 "+(18+i)+" 368 "+(38-i*.5)}
          fill="none" stroke={i<9?"var(--light-ray)":i<18?"var(--light-split)":"var(--light-scatter)"} stroke-width=".8" opacity=".64"/>
        {/each}
      </svg>
    </div>
    <div class="reply">
      <small>{topic==="signal"?"Rule check":topic==="brief"?"Market brief":chips.find(c=>c[0]===topic)?.[1]??"Local help"} · {replay?"Replay":"On device"}</small>
      <p>{reply}</p>
      {#if topic==="signal"&&row?.signal}
        {#each row.signal.rows as r}
        <div class="factor"><b>{r.name}</b> {r.metric} {r.value.toFixed(2)} · {r.state}</div>
        {/each}
      {/if}
    </div>
    <div class="chips">{#each chips as chip}<button aria-pressed={topic===chip[0]} onclick={()=>topic=chip[0]}>{chip[1]}</button>{/each}</div>
    <form onsubmit={submit}>
      <input aria-label="Ask the local rules" placeholder={"Why is "+symbol+" waiting?"} bind:value={question} maxlength="160"/>
      <button aria-label="Ask locally" disabled={!question.trim()}>↑</button>
    </form>
  {:else if mode==="Web research"}
    <WebResearch {symbol} {now} {status} {pick} connect={()=>assistant?.open()}/>
    <details><summary>Local research tools</summary>
    {#if row}
      <a href={"/workspace?market="+row.asset.market+"&asset="+row.symbol+"&interval="+row.data?.interval+"&view=strategy"}>Open {row.symbol} strategy lab →</a>
    {/if}
    <a href="/workspace/filings">Compare SEC filings →</a>
    <a href="/workspace/macro">Inspect macro revisions →</a>
    </details>
  {:else}
    <button onclick={()=>assistant?.open()}>{status?.state==="connected"?"Manage ChatGPT":"Connect ChatGPT"}</button>
    {#if status?.state==="connected"&&now<(status.expires??0)}
      <ModelSelector {status} bind:model bind:effort task="brief" disabled={busy} onchange={()=>answer=""}/>
    {/if}
    {#if code&&!replay}
      <p>Send three anonymous rule targets for {row?.symbol}. Plan usage applies.</p>
      <details><summary>Exact request</summary>{briefingPrompt(code)}</details>
      <button disabled={busy||!status?.models?.[model]||now>=(status.expires??0)} onclick={ask}>{busy?"Preparing…":"Generate brief"}</button>
    {:else}<p>Requires fresh rule observations in live mode.</p>{/if}
    {#if error}<p>{error}</p>{/if}
    {#if answer}<small>Unverified model commentary · {descriptor}</small><p>{answer}</p>{/if}
  {/if}
</div>
<style>
  .copilot{display:flex;flex-direction:column;gap:13px;padding:17px;height:100%;background:linear-gradient(145deg,var(--color-brand-primary-soft),transparent 65%)}
  header,.chips,form{display:flex;gap:7px;align-items:center}
  .chips{flex-wrap:wrap;gap:5px}
  .modes{display:flex;gap:3px;padding:3px;background:var(--color-surface-0);border-radius:9px}
  .modes button{flex:1;white-space:nowrap;background:transparent;font-size:12px;border:1px solid transparent;padding:7px 2px}
  .modes button[aria-pressed=true]{color:var(--color-text-primary);background:color-mix(in srgb,var(--light-split) 14%,var(--color-surface-1));border-color:color-mix(in srgb,var(--light-split) 44%,transparent)}
  .symbol{color:var(--light-ray)}
  .wave{position:relative;margin:0 -18px;flex:1 0 52px;max-height:90px;mask-image:linear-gradient(to right,transparent,black 18%,black 82%,transparent)}
  .wave svg{position:absolute;inset:0;width:100%;height:100%;filter:drop-shadow(0 0 7px color-mix(in srgb,var(--light-split) 50%,transparent))}
  .copilot header svg{color:var(--light-ray);fill:color-mix(in srgb,var(--light-ray) 30%,transparent);stroke:currentColor;filter:drop-shadow(0 0 7px var(--light-ray))}
  .copilot details a{display:block;margin-top:6px}
  @container(max-width:328px){.modes button{font-size:10.5px}.copilot{padding:12px;gap:9px}}
  svg{width:20px;fill:none;stroke:var(--color-brand-primary);stroke-width:1.5}
  h2{font-size:16px;font-weight:600;flex:1;margin:0}
  button,input,a{border:1px solid var(--color-border-default);background:var(--color-surface-solid);border-radius:6px;color:var(--color-text-secondary);padding:7px 10px;font-size:12px;min-width:0;cursor:pointer;text-decoration:none}
  button:disabled{opacity:.6;cursor:default}
  .chips button{border-radius:14px;padding:4px 9px}
  button:hover,[aria-pressed=true],a:hover{color:var(--color-brand-primary);background:var(--color-brand-primary-soft);border-color:var(--color-brand-primary)}
  .reply{padding:6px 0}
  small{font:500 10px var(--font-mono);text-transform:uppercase;letter-spacing:.09em;color:var(--color-chart-secondary)}
  p,.factor,details{font-size:13px;line-height:1.53;margin:5px 0 0;overflow-wrap:anywhere}
  details,.factor{color:var(--color-text-secondary);font-size:12px}summary{cursor:pointer}
  .copilot form{display:flex;flex-direction:row;flex-wrap:nowrap;margin-top:auto;background:var(--color-surface-0);border:1px solid var(--color-border-strong);border-radius:8px;padding:5px}
  input{flex:1;background:transparent;border:none;cursor:text;color:var(--color-text-primary)}
  form button{color:var(--color-surface-solid);background:var(--color-brand-primary);font-size:18px;line-height:20px;padding:4px 9px}
</style>
