<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import { newsArchive,archiveProblem } from "$lib/references";
  import {activeCollector,describeStatus,historyFor} from "$lib/newsHistory";
  import {isNews,topics,type NewsId} from "$lib/context";
  import { stamp } from "$lib/markets";
  import {tabNonce} from "$lib/localTab";
  import type { Snapshot } from "$lib/markets";
  import NewsReactions from "./NewsReactions.svelte";

  let {now,topic,snapshots=[],compact=false}:{now:number;topic:NewsId;snapshots?:Snapshot[];compact?:boolean}=$props();
  const status=$derived($newsArchive?.status);
  const current=$derived(activeCollector(status,now));
  const title=$derived(describeStatus(status,now));
  const source=$derived(status?.source.replace(/-tone$/,"")??"");
  const records=$derived($newsArchive?.records??[]);
  const rows=$derived(records.filter(r=>r.id===topic||r.id===topic+"-tone"));
  let cutoff=$state<number|null>(null);
  let point=$state<number|null>(null);
  let mode=$state("Share");
  let stopping=$state(0),confirmEnd=$state(0),stopError=$state(false);
  async function stop(start:number){
    if(start!==status?.start||!current||start!==confirmEnd)return;
    stopping=start;
    stopError=false;
    confirmEnd=0;
    try{
      const response=await terminalFetch("/__news/stop",{method:"POST",credentials:"omit",cache:"no-store",redirect:"error",
        signal:AbortSignal.timeout(5000),headers:{"X-Prismatik-Desk":"1","X-Prismatik-Tab":tabNonce(),"X-Prismatik-Session":String(start)}});
      if(!response.ok||!(await response.json())?.stopping)throw Error();
    }catch{stopError=true;stopping=0;}
  }
  let condition=$state("All observations");
  $effect(()=>{void topic;cutoff=null;point=null;});
  const history=$derived(historyFor(records,topic,cutoff??Number.MAX_SAFE_INTEGER));
  const candidates=$derived(condition==="Positive tone"?history.paired.filter(e=>e.tone!>0):
    condition==="Negative tone"?history.paired.filter(e=>e.tone!<0):
    condition==="Rising coverage"?history.events.filter(e=>e.momentum!>0):
    condition==="Falling coverage"?history.events.filter(e=>e.momentum!<0):history.events);
  const bars=$derived(history.points.slice(-96));
  const maximum=$derived(Math.max(.000001,...bars.map(b=>b.share)));
  const toneMax=$derived(Math.max(1,...bars.map(b=>Math.abs(b.tone?.value??0))));
  const focus=$derived(bars.find(b=>b.at===point)??bars.at(-1));
  const tone=$derived(history.latest?.tone);
  const delta=(v:number)=>(v>0?"+":"")+v.toFixed(2);
  const label=$derived(isNews(source)?topics[source].metric+(status?.source.endsWith("-tone")?" tone":" volume"):"");
  const next=$derived(Math.max(0,Math.ceil(((status?.next??0)-now)/1000)));
  const idx=$derived(cutoff===null?rows.length-1:rows.findIndex(v=>v.observedAt===cutoff));
</script>
<section class:compact aria-label="GDELT collection and history">
  <header>
    <div><small>GDELT · LOCAL ARCHIVE</small><h3>{$archiveProblem?"History unavailable":title}</h3></div>
    {#if status}
      <div><small>Last request</small><b>{label}</b><small>{status.last?stamp(status.last):"Awaiting slot"}</small></div>
      <div><small>Saved / attempted</small><b>{status.successes} / {status.attempts}</b><small>Current session</small></div>
      <div><small>{current?"Next request":"Session end"}</small><b>{current?status.status==="requesting"?"In progress":status.next>=status.until?"No further slot":Math.floor(next/60)+"m "+String(next%60).padStart(2,"0")+"s":stamp(status.until)}</b>
        {#if current}<small>Ends {stamp(status.until)}</small>{/if}
      </div>
    {/if}
  </header>
  {#if $archiveProblem}
    <p role="alert">The local reader could not verify the archive. Check the connector and storage before using these observations.</p>
  {:else if status&&current&&status.status==="busy"}
    <p>GDELT limited the last request. All topics are waiting together. Missing intervals stay blank.</p>
  {:else if !status}
    <p>Review access before starting a local collection. Individual checks alone do not enable aggregate storage.</p>
  {/if}
  <details>
    <summary>Collector controls and evidence · {$newsArchive?.count??0} batches</summary>
    <p>Collection runs separately from this tab. Topic switches control the workspace display and live study.</p>
    {#if current&&status}
      {@const session=status.start}
      {#if stopping===session}
        <p role="status">Stop requested. A request already in progress can finish.</p>
      {:else if confirmEnd===session}
        <p>End this collection for all topics? Saved history stays available. Restarting requires a new grant.</p>
        <button onclick={()=>stop(session)}>End collection</button>
        <button onclick={()=>confirmEnd=0}>Cancel</button>
      {:else}
        <button onclick={()=>confirmEnd=session}>Stop collection</button>
      {/if}
      {#if stopError}<p role="alert">Could not stop from this tab. Run this from the project directory.</p><code>python -I scripts/collect_news.py --stop</code>{/if}
    {/if}
    <p>After an interruption, resume an unexpired grant without extending it.</p>
    <code>python -I scripts/collect_news.py --resume</code>
    {#if $newsArchive?.count}
      <code>Chain head · {$newsArchive.head}<br/>Merkle root · {$newsArchive.root}</code>
      <p>Verified BLAKE3 chain · newest {$newsArchive.records.length} batches available in this view. Keep a separate checkpoint to detect replacement or truncation of the whole ledger.</p>
    {/if}
  </details>
  {#if !compact}
    <div class="rule"></div>
    <div class="heading">
      <h3>{topics[topic].metric} · {cutoff===null?"Coverage history":"As observed"}</h3>
      <small>{history.requests} batches · {history.points.length} intervals · {history.revisions} volume revisions · {history.gaps} gaps</small>
    </div>
    {#if history.points.length}
      <div class="numbers">
        <div><small>Latest share</small><strong>{((history.latest?.share??0)*100).toFixed(3)}%</strong></div>
        <div><small>Momentum · vs prior hour</small><strong>{history.momentum===null?"—":delta(history.momentum)+" bp"}</strong></div>
        <div><small>Matched tone · latest interval</small><strong>{tone?delta(tone.value):"—"}</strong></div>
        <div><small>Tone coverage</small><strong>{history.scored} / {history.points.length}</strong></div>
      </div>
      <div class="heading">
        <div>{#each ["Share","Tone"] as option}<button aria-pressed={mode===option} onclick={()=>mode=option}>{option}</button>{/each}</div>
        <small>{mode==="Share"?"Matching articles as a share of all monitored news":"GDELT average language tone · centered on zero"}</small>
      </div>
      <div class="line" class:tone={mode==="Tone"}>
        {#each bars as b,i}
          {@const val=mode==="Share"?b.share/maximum:(b.tone?.value??0)/toneMax}
          <button class="column" class:gap={i>0&&b.at-bars[i-1].at!==900000}
            aria-label={stamp(b.at)+" · "+b.hits+" articles"} aria-pressed={b.at===focus?.at}
            onfocus={()=>point=b.at} onpointerenter={()=>point=b.at} onclick={()=>point=b.at}>
            {#if mode==="Share"||b.tone}
              <i class:negative={val<0} style:height={Math.max(1,Math.abs(val)*(mode==="Share"?100:50))+"%"} style:bottom={(mode==="Share"?0:50+Math.min(0,val)*50)+"%"}></i>
            {/if}
          </button>
        {/each}
      </div>
      {#if focus}
        <small>{stamp(focus.at)} · {focus.hits} / {focus.total} articles · {(focus.share*100).toFixed(3)}% · Tone {focus.tone?delta(focus.tone.value):"unavailable"}</small>
        <details>
          <summary>Interval evidence · {focus.revisions} volume revisions</summary>
          <code>Count received {stamp(focus.observedAt)} · {focus.hash}</code>
          {#if focus.tone}<code>Tone received {stamp(focus.tone.observedAt)} · {focus.tone.hash}</code>{/if}
        </details>
      {/if}
    {:else}
      <p>{history.requests?"Waiting for count data to match tone.":"No verified intervals for this topic yet."} Coverage and tone appear after a successful retrieval.</p>
    {/if}
    {#if rows.length>1}
      <label>Known by
        <input type="range" min="0" max={rows.length-1} value={Math.max(0,idx)} oninput={e=>{cutoff=rows[+e.currentTarget.value].observedAt;point=null;}}/>
        {cutoff!==null?stamp(cutoff):"Latest"}
        <button onclick={()=>{cutoff=null;point=null;}}>Latest</button>
      </label>
    {/if}
    <p>Momentum measures the change in coverage share between two consecutive full hours. Tone describes language in matching articles. It can differ from market sentiment. Gaps break the comparison.</p>
    <label>Compare market reactions after
      <select aria-label="News condition" bind:value={condition}>
        {#each ["All observations","Positive tone","Negative tone","Rising coverage","Falling coverage"] as value}
          <option>{value}</option>
        {/each}
      </select>
      <small>{candidates.length} eligible observations · {condition.includes("tone")?"Clock starts once both measures arrive":"Clock starts at count receipt"}</small>
    </label>
  {/if}
</section>
{#if !compact}
  <NewsReactions {snapshots} now={Math.min(cutoff??now,now)} {topic} events={candidates}/>
{/if}
<style>
  section{--accent:var(--color-brand-primary);--edge:1px solid var(--color-border-default);background:linear-gradient(100deg,var(--color-brand-primary-soft),transparent 65%),var(--color-surface-1);color:var(--color-text-primary);border:var(--edge);border-radius:9px;padding:15px 17px;font:13px/1.5 var(--font-sans);margin:10px 0;min-width:0}
  header,.numbers{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,185px),1fr));gap:14px}
  header div,.numbers div{display:grid;align-content:center;gap:4px}
  h3{font:600 16px var(--font-sans);margin:0;letter-spacing:-.015em}
  b{font:500 14px var(--font-mono)}
  small,code,label{font:11px/1.5 var(--font-mono);color:var(--color-text-secondary)}
  .heading,label{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}
  .heading{margin:12px 0}
  .rule{border-top:var(--edge);margin-top:15px}
  strong{font:500 21px var(--font-mono)}
  p{margin:9px 0 0;color:var(--color-text-secondary);font-size:12px}
  details{margin-top:8px}
  summary{cursor:pointer;color:var(--accent);font-size:12px}
  code{display:block;overflow-wrap:anywhere;padding:7px;background:var(--color-surface-1);margin-top:6px}
  input{flex:1;min-width:110px;accent-color:var(--accent)}
  label{margin-top:12px}
  button,select{border:var(--edge);background:var(--color-surface-1);padding:5px 9px;cursor:pointer;color:inherit;border-radius:4px;font:12px var(--font-sans)}
  button[aria-pressed=true]{background:var(--color-brand-primary-soft);color:var(--accent)}
  .line{display:flex;height:110px;gap:2px;margin-block:6px;overflow-x:auto}
  .tone{background:linear-gradient(transparent 49.5%,var(--color-border-default) 50%,transparent 50.5%)}
  .column{flex:1 0 3px;max-width:34px;position:relative;background:none;border:0;padding:0;border-radius:0}
  .gap{margin-left:8px;border-left:1px dashed var(--color-text-tertiary)}
  i{position:absolute;left:0;width:100%;background:var(--accent)}
  .tone i{background:var(--color-chart-secondary)}
  .tone .negative{background:var(--color-text-primary)}
  .compact{margin:0}
</style>
