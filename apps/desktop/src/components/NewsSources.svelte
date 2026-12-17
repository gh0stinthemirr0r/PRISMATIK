<script lang="ts">
  import { page } from "$app/state";
  import { isRelease, isNews, contextSchema, type NewsId } from "$lib/context";
  import { newsArchive, sessionNews, references, archiveProblem } from "$lib/references";
  import { describeStatus, latestReading } from "$lib/newsHistory";
  import { formatReading, verified } from "$lib/feedPolicy";
  import { stamp, type Snapshot } from "$lib/markets";
  import { compareSources, maxSourceBytes, receipt, scope, sourceFile, sourceLabel, type Source } from "$lib/newsSources";
  import NewsReactions from "./NewsReactions.svelte";

  let {topic, now, snapshots}:{topic:NewsId;now:number;snapshots:Snapshot[]}=$props();
  let chosen=$state<Source|null>(null);
  const anchor=$derived(chosen && scope(topic).includes(chosen)?chosen:topic);
  let history=$state.raw<Awaited<ReturnType<typeof sourceFile>>>();
  let error=$state(""), loading=$state(false), cursor=$state<number|null>(null);
  let index=$state(-1);
  let generation=0;
  $effect(()=>{
    const preferred=page.url.searchParams.get("anchor")??"";
    const ids=scope(topic);
    chosen=isRelease(preferred)&&ids.includes(preferred)?preferred:null;
    cursor=null;
    index=-1;
  });
  function reset(){
    generation++;
    history=undefined;
    error="";
    loading=false;
    cursor=null;
    index=-1;
  }
  async function inspect(file?:File){
    if(!file)return;
    reset();
    const id=generation;
    loading=true;
    try{
      if(file.size>maxSourceBytes)throw Error("Choose a file up to 2 MiB.");
      const result=await sourceFile(await file.arrayBuffer(),Date.now());
      if(id===generation)history=result;
    }catch(e){
      if(id===generation)error=e instanceof Error?e.message:"Cannot open file.";
    }finally{if(id===generation)loading=false;}
  }
  const rows=$derived.by(()=>{
    const ids=scope(topic);
    if(history)return history.readings.filter(r=>ids.includes(r.provider));
    const archive=($newsArchive?.records??[]).flatMap(b=>{
      if(b.id!==topic)return [];
      const r=latestReading(b), item=r&&receipt(r);
      return item?[item]:[];
    });
    return [...archive,...$sessionNews.filter(r=>ids.includes(r.provider))].sort((a,b)=>a.observedAt-b.observedAt);
  });
  const cutoff=$derived(Math.min(now,cursor??now));
  const report=$derived(compareSources(rows,topic,anchor,cutoff));
  const sources=$derived(report.ids.map(id=>{
    const reading=report.latest.get(id)?.reading;
    const ref=$references[id];
    const status=history||cursor!==null?(reading?"Observed":"No records"):
      ref?.on&&verified(id,now,undefined,ref)?"Enabled":ref?.checking?"Checking":ref?.issue?"Check feed":
      isNews(id)?$archiveProblem?"Archive unavailable":describeStatus($newsArchive?.status,now):"Off";
    return {id,reading,status};
  }));
  const recent=$derived(report.events.slice(-32));
  const selected=$derived(recent.find(e=>e.observedAt===index)??recent.at(-1));
  const multi=$derived(report.events.filter(e=>e.activity==="multiple").length);
  const single=$derived(report.events.filter(e=>e.activity==="single").length);
  const unknown=$derived(report.events.length-multi-single);
  const labels={multiple:"Other activity",single:"Observed quiet",unknown:"No comparison"};
  const pct=(value:number)=>100*value/(report.events.length||1)+"%";
</script>

<section aria-label="Multi-source news research">
  <header>
    <div>
      <small class="eyebrow">Event study · {history?"Local replay":cursor!==null?"Historical cutoff":"Workspace & archive"}</small>
      <h3>What else happened in the preceding hour?</h3>
    </div>
    <details class="load">
      <summary>Import observations</summary>
      <p>Use authorized JSON with up to 10,000 rows and 2 MiB. Supply source, observedAt, asOf and value. GDELT rows also need coverage. Use increasing UTC receipt times in milliseconds.</p>
      <p>Use the source IDs below. Finnhub uses the last completed UTC hour’s start and GDELT uses a completed quarter-hour start, both in YYYY-MM-DDTHH:mm:ssZ. BLS uses YYYY-MM-01. SEC uses its filing day in YYYY-MM-DD.</p>
      <code>coverage · total, priorHits, priorTotal, bins, minutes (15)</code>
      <input type="file" aria-label="Local source observations" accept=".json,application/json" disabled={loading}
        onchange={e=>{void inspect(e.currentTarget.files?.[0]);e.currentTarget.value="";}}/>
      {#if error}<p role="alert">{error}</p>{/if}
    </details>
  </header>
  {#if history}
    <div class="notice">
      <span>Unverified local observations · {rows.length} in scope / {history.readings.length} supplied</span>
      <button onclick={reset}>Clear replay</button>
      <code>File SHA-256 · {history.hash}</code>
    </div>
  {/if}
  <p>Choose a starting event. Compare it with the other feeds already observed, then inspect subsequent price changes.</p>
  <div class="sources">
    {#each sources as item (item.id)}
      {@const id=item.id}
      <article class:active={anchor===id}>
        <button class="select" aria-pressed={anchor===id} onclick={()=>{chosen=id;index=-1;}}>
          <span class="top"><i></i>{sourceLabel(id).split(" · ")[0]}<small>{item.status}</small></span>
          <b>{contextSchema[id].metric}</b>
          <span class="value">{item.reading?formatReading(item.reading):"—"}</span>
          <small>{item.reading?"Seen "+stamp(item.reading.observedAt).slice(0,16)+" UTC":"No eligible reading"}</small>
        </button>
        <div class="base"><small>{id}</small><a href={"/workspace/integrations?provider="+id} aria-label={"Manage "+sourceLabel(id)}>Feed ↗</a></div>
      </article>
    {/each}
  </div>
  {#if rows.length>1}
    <label>Known by
      <input type="range" min="0" max={rows.length-1} value={cursor===null?rows.length-1:Math.max(0,rows.findIndex(r=>r.observedAt===cursor))}
        oninput={e=>{cursor=rows[Number(e.currentTarget.value)].observedAt;index=-1;}}/>
      <small>{cursor===null?"Latest":stamp(cursor)}</small>
      <button onclick={()=>{cursor=null;index=-1;}}>Latest</button>
    </label>
  {/if}
  <div class="split">
    <div class="counts">
      <small class="eyebrow">{sourceLabel(anchor)} · {report.events.length} events</small>
      <div class="strip" aria-hidden="true">
        <span style:width={pct(multi)}></span><span style:width={pct(single)}></span><span style:width={pct(unknown)}></span>
      </div>
      <div class="legend">
        <span><strong>{multi}</strong>Other activity</span>
        <span><strong>{single}</strong>Observed quiet</span>
        <span><strong>{unknown}</strong>No comparison</span>
      </div>
    </div>
    <div class="trace">
      {#if selected}
        <small>Latest {recent.length} events · earliest first</small>
        <div class="markers">
          {#each recent as e}
            <button aria-label={stamp(e.observedAt)+" · "+labels[e.activity]} aria-pressed={selected===e}
              onclick={()=>index=e.observedAt} class={e.activity}></button>
          {/each}
        </div>
        <b>{labels[selected.activity]} · {stamp(selected.observedAt)}</b>
        <details>
          <summary>Inspect receipts and timing</summary>
          {#each [selected.anchor,...selected.peers] as o}
            <p>{sourceLabel(o.reading.provider)} · {formatReading(o.reading)} · {o.reading.asOf} · {o===selected.anchor?"Starting event":((selected.observedAt-o.reading.observedAt)/60000).toFixed(1)+" min earlier"}</p>
            <code>{stamp(o.reading.observedAt)} · {o.reading.hash}</code>
            {#if o.previous && (o.reading.provider==="bls-cpi"||o.reading.provider==="sec-filings")}
              <code>Previous period {o.previous.asOf} · {stamp(o.previous.observedAt)} · {o.previous.hash}</code>
            {/if}
          {/each}
        </details>
      {:else}
        <b>{report.latest.has(anchor)?"Waiting for a new event":"Start a comparison"}</b>
        <p>{history?"Check the topic and receipt times in your file.":"Enable the starting feed and a second source in Feeds, or import authorized observations."}
          {anchor==="bls-cpi"||anchor==="sec-filings"?"The first check establishes a baseline. A new period is required.":"Only covered periods with matches start events."}</p>
      {/if}
    </div>
  </div>
  <details class="method">
    <summary>What counts as activity?</summary>
    <p>GDELT uses the first timely positive count with a usable baseline. Finnhub counts items in its returned category page. A covered interval with zero matches is quiet. Missing comparisons stay unknown and are excluded from scoring.</p>
    <p>Only a new period following a recent check counts for CPI or Apple 8-Ks. Repeats and revisions never start a second event. Receipt time can be later than publication. Broad news and individual filings can coincide without being related.</p>
    <p>Comparisons use the latest eligible activity or quiet observation per other provider in the preceding 60 minutes. Only GDELT has a persistent archive. Other enabled readings stay in this workspace, up to 1,024 entries. The file view replaces all of them.</p>
  </details>
</section>
<NewsReactions {topic} {snapshots} now={cutoff} comparison={{anchor,events:report.events,replay:!!history}}/>

<style>
  section{--edge:1px solid var(--color-border-default);--muted:var(--color-text-tertiary);--aqua:var(--color-chart-secondary);--accent:var(--color-brand-primary);--soft:var(--color-brand-primary-soft);font:13px/1.5 var(--font-sans);color:var(--color-text-primary);container-type:inline-size;padding:16px 0;min-width:0}
  header,.top,.base,.legend,.notice,label{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:space-between}
  h3{font:600 19px/1.35 var(--font-sans);letter-spacing:-.025em;margin:3px 0}
  p{color:var(--color-text-secondary);font-size:12px;margin:6px 0 10px}
  a,summary{font:500 12px var(--font-sans);color:var(--accent);cursor:pointer}
  small,code,.legend{font:11px/1.5 var(--font-mono);color:var(--muted)}
  code{display:block;overflow-wrap:anywhere;width:100%}
  .eyebrow{text-transform:uppercase;letter-spacing:.09em;color:var(--aqua)}
  .sources{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:9px;margin:13px 0}
  article,.trace,.notice{border:var(--edge);border-radius:8px;background:var(--color-surface-0);overflow:hidden;min-width:0}
  article.active{border-color:var(--accent);background:linear-gradient(130deg,var(--soft),transparent 130%),var(--color-surface-0)}
  button,input::file-selector-button{font:inherit;border:var(--edge);border-radius:6px;background:var(--color-surface-1);color:inherit;padding:5px 10px;cursor:pointer}
  .select{width:100%;padding:13px 14px 6px;text-align:left;display:grid;gap:3px;background:none;border:0}
  button:hover,input::file-selector-button:hover{background:var(--soft)}
  .top{justify-content:start;font:500 11px var(--font-mono);margin-bottom:6px;color:var(--color-text-secondary)}
  .top small{margin-left:auto}
  .top i{width:10px;height:10px;border-radius:50%;border:1px solid var(--muted)}
  .active i{background:var(--accent);border-color:var(--accent);box-shadow:inset 0 0 0 2px var(--color-surface-0)}
  .value{font:500 19px var(--font-mono);color:var(--aqua);margin:2px 0}
  .base{padding:7px 14px 10px}
  .split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px;align-items:center;margin:14px 0}
  .legend span{display:grid}
  .legend strong{font:500 18px var(--font-mono);color:var(--color-text-primary)}
  .strip,.markers{display:flex;gap:2px;margin:8px 0}
  .strip{background:var(--color-surface-2);border-radius:3px;height:5px;overflow:hidden}
  .strip span:first-child,.multiple{background:var(--aqua)}
  .strip span:nth-child(2),.single{background:var(--accent)}
  .strip span:last-child,.unknown{background:var(--muted)}
  .trace,.notice{padding:12px 14px}
  .trace p{margin:3px 0}
  .trace details{margin-top:8px}
  .markers button{padding:0;height:20px;flex:1;max-width:26px;border-radius:2px;border:0}
  .markers button[aria-pressed=true],.markers button:hover{outline:1px solid var(--color-text-primary);outline-offset:1px}
  .method{border-top:var(--edge);padding-top:10px}
  .notice{border-color:var(--accent);margin-top:10px}
  input{max-width:100%;accent-color:var(--aqua)}
  input[type=range]{flex:1}
  .load[open]{width:100%}
  [role=alert]{color:var(--color-down)}
  @container(max-width:850px){.sources{grid-auto-flow:row;grid-template-columns:repeat(2,minmax(0,1fr))}.split{grid-template-columns:minmax(0,1fr)}}
  @container(max-width:420px){.sources{grid-template-columns:minmax(0,1fr)}}
</style>
