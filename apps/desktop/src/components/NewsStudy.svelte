<script lang="ts">
  import { page } from "$app/state";
  import { feeds } from "$lib/feed";
  import { newsStudies,references,faults,newsArchive } from "$lib/references";
  import { activeCollector } from "$lib/newsHistory";
  import NewsSources from "./NewsSources.svelte";
  import NewsHistory from "./NewsHistory.svelte";
  import NewsReactions from "./NewsReactions.svelte";
  import { attention,emptyStudy,minimumGroup,summarize } from "$lib/newsStudy";
  import {isNews,topics,newsIds,type NewsId} from "$lib/context";
  import {replayFile,type ImportedNews} from "$lib/newsReplay";
  import {coreSession} from "$lib/stockSessions";
  import USNews from "./USNews.svelte";
  import { percent,stamp,type Snapshot } from "$lib/markets";

  let {now,collecting,snapshots,standalone=false}:{now:number;collecting:boolean;snapshots:Snapshot[];standalone?:boolean}=$props();
  let expanded=$state(false);
  let comparison=$state(false);
  let topic=$state<NewsId>("gdelt");
  let source=$state<ImportedNews>("gdelt");
  let archive=$state.raw<Awaited<ReturnType<typeof replayFile>>>();
  let error=$state(""),loading=$state(false);
  let generation=0;
  function reset(){
    generation++;
    archive=undefined;
    error="";
    loading=false;
  }
  function select(id:NewsId){
    topic=id;
    reset();
    source="gdelt";
  }
  $effect(()=>{
    const id=page.url.searchParams.get("study")??"";
    expanded=standalone||isNews(id);
    comparison=page.url.searchParams.get("panel")==="sources";
    select(isNews(id)?id:page.url.searchParams.get("market")==="stocks"?"gdelt-us-stocks":"gdelt");
  });
  async function inspect(file?:File){
    if(!file)return;
    reset();
    if(file.size>2*1024*1024){error="Use a file up to 2 MiB.";return;}
    const request=generation,series=topic,origin=source;
    loading=true;
    try{
      const data=await replayFile(await file.arrayBuffer(),Date.now(),series,origin);
      if(request===generation)archive=data;
    }catch(e){
      if(request===generation)error=e instanceof Error?e.message:"Unable to read file.";
    }finally{if(request===generation)loading=false;}
  }
  const symbol=$derived(topic==="gdelt"?"BTC":"SPY");
  const feed=$derived($references[topic]);
  const study=$derived(archive?.study??$newsStudies[topic]??emptyStudy());
  const news=$derived(!archive&&feed?.on?feed.reading:undefined);
  const signal=$derived(attention(news,now));
  const stats=$derived(summarize(study));
  const pending=$derived(study.pending);
  const last=$derived(pending??study.results.at(-1));
  const estimate=$derived((archive?last:pending)?.forecast);
  const recent=$derived(study.results.slice(-64));
  const scale=$derived(Math.max(.01,...recent.map(r=>Math.abs(r.move))));
  let cursor=$state(-1);
  const highlighted=$derived(recent[cursor]??recent.at(-1));
  const enough=$derived(stats.groups.every(g=>g.n>=minimumGroup));
  const probability=(p:number)=>(100*p).toFixed(1)+"%";
  const reason=$derived(archive?"Local replay · "+source+" · "+archive.rows+" rows":feed?.issue?faults[feed.issue]:!feed?.on?
    feed?.collector?"Topic muted in Feeds":activeCollector($newsArchive?.status,now)?"Waiting for verified coverage":"Enable GDELT or test a local file":
    symbol==="BTC"&&!$feeds.crypto?"Enable Kraken for BTC prices":symbol==="SPY"&&!$feeds.stocks?"Enable Alpaca IEX for SPY prices":
    !collecting?"Market collection paused":symbol==="SPY"&&coreSession(now)!=="open"?"Outside verified US core hours":
    pending?now>pending.due+60000?"Outcome window missed":"Tracking until "+stamp(pending.due).slice(11):
    !signal?"Waiting for recent coverage and a complete baseline":"Waiting for a new bin and subsequent BTC quote");
</script>

<section aria-label="News forecast study" class:standalone>
  <button type="button" aria-expanded={expanded} onclick={()=>expanded=!expanded}>
    <svg aria-hidden="true" width="32" height="28" viewBox="0 0 32 28" fill="none" stroke="currentColor">
      <circle cx="13" cy="14" r="11"/><ellipse cx="13" cy="14" rx="5" ry="11"/>
      <path d="M3 10h19M3 18h6" /><path d="M8 16h5l3-5 4 11 4-8h7" stroke="var(--aqua)" stroke-width="2"/>
    </svg>
    <span><b>News impact · {topics[topic].metric}</b><small>{comparison?"Source comparison · US stocks & crypto":"Forecast study · "+symbol+" · 60 min"}</small></span>
    <span class="status">{comparison?"Receipt-time research":(signal?signal.ratio.toFixed(2)+"× coverage · ":"")+reason}</span>
    <span class="expand">{expanded?"Hide":"Inspect"} {expanded?"−":"+"}</span>
  </button>
  {#if expanded}
    <div class="body">
      <div class="modes" role="group" aria-label="News analysis">
        <button aria-pressed={!comparison} onclick={()=>comparison=false}>Coverage &amp; trends</button>
        <button aria-pressed={comparison} onclick={()=>{reset();comparison=true;}}>Compare sources</button>
      </div>
      {#if !comparison&&!archive}<USNews {now} {select} {topic}/>{/if}
      <div class="pick">
        <label>Study
          <select aria-label="News study topic" value={topic} onchange={e=>select(e.currentTarget.value as NewsId)}>
            {#each newsIds as id}<option value={id}>{topics[id].metric}</option>{/each}
          </select>
        </label>
        {#if !comparison}<a href={"/workspace/integrations?provider="+topic}>GDELT setup ↗</a>{/if}
      </div>
      {#if comparison}
        <NewsSources {now} {topic} {snapshots}/>
      {:else}
      {#if !archive}
        <NewsHistory {now} {topic} {snapshots}/>
      {:else}
        <NewsReactions {now} {topic} {snapshots} events={archive.events}/>
      {/if}
      <div class="intro">
        <div>
          <h3>Does a surge in coverage precede a move of at least 0.5%?</h3>
          <p>Compare the next hour’s {symbol} move in either direction after elevated and ordinary coverage. {symbol==="SPY"?"The test uses fresh SPY trades from IEX during US core hours.":""} No trade approvals or orders.</p>
        </div>
      </div>
      <details>
        <summary>Test local history · GDELT, Finnhub or Alpha Vantage</summary>
        <p>Use an authorized, normalized JSON export. The file stays in this tab. Replay is isolated from live observations. Times and counts supplied in a file are unverified.</p>
        <div class="pick">
          <select aria-label="Local news source" value={source} onchange={e=>{reset();source=e.currentTarget.value as ImportedNews;}}>
            <option value="gdelt">GDELT</option><option value="finnhub">Finnhub</option><option value="alpha-vantage">Alpha Vantage</option>
          </select>
          <input type="file" aria-label="Load news observations" accept=".json,application/json" disabled={loading}
            onchange={e=>{void inspect(e.currentTarget.files?.[0]);e.currentTarget.value="";}}/>
        </div>
        <small>JSON array · 2 MiB · 10,000 rows maximum · Increasing observedAt in UTC milliseconds</small>
        <code>News → source "{source==="gdelt"?topic:symbol==="BTC"?source+"-btc":topic.replace("gdelt",source)}", observedAt, asOf (UTC bin start), value, coverage &#123; total, priorHits, priorTotal, bins, minutes &#125;<br/>
        Price → source "{symbol==="BTC"?"kraken":"alpaca-iex-spy"}", observedAt, price{symbol==="SPY"?", eventTime (UTC milliseconds)":""}</code>
        {#if error}<p role="alert">{error}</p>{/if}
      </details>
      {#if archive}
        <div class="pick"><strong>Local replay · {source} · {archive.rows} rows</strong><button class="clear" onclick={reset}>Clear and return to live</button></div>
        <code>File SHA-256 {archive.hash}</code>
      {/if}
      <div class="stats">
        <div>
          <small>{archive?"Last trial":"Share vs baseline"}</small>
          <strong>{archive&&last?last.ratio.toFixed(2)+"×":signal?signal.ratio.toFixed(2)+"×":"—"}</strong>
          <span>{archive?study.results.length+" resolved windows":signal&&news?.coverage?news.value+" of "+news.coverage.total.toLocaleString()+" articles · "+news.coverage.bins+" prior bins":"Awaiting eligible coverage"}</span>
        </div>
        {#each stats.groups as group,i}
          <div>
            <small>{i?"Elevated · ≥2×":"Ordinary · <2×"}</small>
            <strong>{group.n?probability(group.hits/group.n):"—"}</strong>
            <span>{group.hits} moves / {group.n} windows</span>
            <div class="track"><i style:width={Math.min(100,100*group.n/minimumGroup)+"%"}></i></div>
          </div>
        {/each}
        <div>
          <small>{archive?"Last trial estimate":"Experimental probability"}</small>
          <strong>{estimate?probability(estimate.conditional):"Withheld"}</strong>
          <span>{estimate?"All windows "+probability(estimate.unconditional):enough?"Awaiting next eligible window":minimumGroup+" prior windows per group required"}</span>
        </div>
      </div>
      {#if signal&&news}
        <p>Source interval starts {stamp(signal.bin)} · Received {stamp(news.observedAt)}</p>
      {/if}
      {#if pending}
        <p>Trial opened {stamp(pending.start.at)} at {pending.ratio.toFixed(2)}× attention. {archive?"Unresolved at file cutoff.":now>pending.due+60000?"No timely quote observed.":"Outcome due "+stamp(pending.due)+"."}</p>
      {/if}
      {#if stats.scores}
        <p>Mean squared probability error over {stats.scored} forward tests · With attention {stats.scores.conditional.toFixed(4)} · Without {stats.scores.unconditional.toFixed(4)} · Lower is better</p>
      {/if}
      {#if study.results.length}
        {#if highlighted}
          <div class="trace">
            <small>Latest {recent.length} outcomes · {symbol} price change · Dashed lines at ±0.5%</small>
            <div class="plot">
              {#each [-.005,0,.005] as threshold}
                <div class="guide" style:bottom={50+threshold*50/scale+"%"}></div>
              {/each}
              {#each recent as result,i}
                <button class="bar" class:hot={result.elevated} aria-pressed={result===highlighted}
                  aria-label={stamp(result.start.at)+" · "+result.ratio.toFixed(2)+"× · "+percent(result.move*100)}
                  onfocus={()=>cursor=i} onpointerenter={()=>cursor=i} onclick={()=>cursor=i}>
                  <i style:height={Math.max(1,Math.abs(result.move)*50/scale)+"%"} style:bottom={50+Math.min(0,result.move)*50/scale+"%"}></i>
                </button>
              {/each}
            </div>
            <small>{stamp(highlighted.start.at)} · {highlighted.elevated?"Elevated":"Ordinary"} · {highlighted.ratio.toFixed(2)}× coverage · {symbol} {percent(highlighted.move*100)}</small>
          </div>
        {/if}
        <div class="results">
          {#each study.results.slice(-8).reverse() as row}
            <details>
              <summary>{stamp(row.start.at)} · {row.ratio.toFixed(2)}× · {symbol} {percent(row.move*100)} · {row.hit?"Threshold met":"Below threshold"}</summary>
              <p>News seen {stamp(row.observed)} · {symbol} outcome {stamp(row.end.at)}</p>
              {#if row.forecast}<p>With attention {probability(row.forecast.conditional)} · Without {probability(row.forecast.unconditional)}</p>{/if}
              {#if !archive}<code>GDELT {row.hash}<br/>Start {row.start.hash}<br/>End {row.end.hash}</code>{/if}
            </details>
          {/each}
        </div>
      {/if}
      <details>
        <summary>How the test works · {study.missed} missed windows</summary>
        <p>Each completed 15-minute interval uses the topic’s share of all monitored news. The baseline pools at least eight consecutive earlier intervals with at least ten matches. Intervals starting over one hour ago are excluded. A surge means at least twice the baseline.</p>
        <p>For live studies keep both feeds active in a visible monitoring view. Each trial starts with a fresh price after the news arrived. Only the first eligible quote observed 60 to 61 minutes later can score it. No overlapping windows or historical backfill.</p>
        <p>After both groups reach {minimumGroup} outcomes, the next trial freezes two estimates. Each uses (moves + 1) / (windows + 2), once for its own group and once across both. Scores use only later outcomes. Observations can be correlated. This test estimates magnitude, with no directional or profit claim.</p>
        <p>The latest 256 outcomes stay in this tab. Switching GDELT off, leaving the workspace or reloading clears the study.</p>
      </details>
      {/if}
    </div>
  {/if}
</section>

<style>
  section{background:linear-gradient(100deg,color-mix(in srgb,var(--accent) 9%,transparent),transparent 60%),var(--color-surface-1);border-top:var(--edge)}
  .standalone{--edge:1px solid var(--color-border-default);--accent:var(--color-brand-primary);--aqua:var(--color-chart-secondary);--pad:clamp(12px,1.45vw,22px);--muted:var(--color-text-tertiary);font:13px/1.5 var(--font-sans);border:var(--edge);border-radius:10px;container-type:inline-size;color:var(--color-text-primary)}
  .standalone b{font-size:19px;letter-spacing:-.025em}
  .standalone .intro{margin-block:12px}
  .standalone .stats>div{padding:18px}
  .standalone strong{font-size:24px}
  button,.intro{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  button{color:inherit;background:none;cursor:pointer;font:inherit;border:0;text-align:left;width:100%;padding:12px var(--pad)}
  button:hover{background:var(--color-brand-primary-soft)}
  b{font-size:14px}
  svg,.expand,a,summary{color:var(--accent)}
  .pick,label{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin:6px 0}
  select,.clear,input::file-selector-button{color:inherit;background:var(--color-surface-1);border:var(--edge);border-radius:6px;padding:7px 10px;cursor:pointer;width:auto;font:inherit}
  input{max-width:100%}
  .clear{font-size:12px}
  .modes{display:flex;flex-wrap:wrap;gap:3px;margin-bottom:12px;border-bottom:var(--edge)}
  .modes button{width:auto;padding:8px 12px;font:500 13px var(--font-sans);border-bottom:2px solid transparent;color:var(--color-text-secondary)}
  .modes button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:var(--color-brand-primary-soft)}
  a,.expand{font-weight:600;white-space:nowrap}
  small,.status,code{font:11px/1.6 var(--font-mono);color:var(--muted);display:block}
  .status{flex:1 1 160px;text-align:right}
  .body{padding:2px var(--pad) 15px}
  h3{font:600 16px var(--font-sans);margin:0}
  p,.stats span{color:var(--color-text-secondary);font-size:12px;line-height:1.5;margin:5px 0}
  .intro>div{flex:1 1 300px}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:8px;margin:12px 0}
  .stats>div{background:var(--color-surface-1);padding:13px;border-radius:6px;border:var(--edge)}
  strong{font:500 20px var(--font-mono);display:block;margin:4px 0}
  .track{margin-top:9px;height:3px;background:var(--color-border-default)}
  i{display:block;height:100%;background:var(--aqua)}
  .trace{margin:12px 0;border:var(--edge);border-radius:8px;padding:13px}
  .plot{position:relative;height:120px;display:flex;gap:3px;margin:12px 0;overflow-x:auto}
  .guide{width:100%;position:absolute;border-bottom:1px dashed var(--muted);opacity:.55}
  .bar{flex:1 0 7px;position:relative;max-width:44px;padding:0}
  .bar i{position:absolute;left:0;width:100%;background:var(--accent)}
  .bar.hot i{background:var(--aqua)}
  .bar[aria-pressed=true]{background:var(--color-brand-primary-soft);outline:1px solid var(--accent);outline-offset:-1px}
  summary{cursor:pointer;font-size:12px;padding-top:6px}
  code{overflow-wrap:anywhere}
  @container(max-width:650px){.status{order:2;text-align:left;flex-basis:100%}.expand{margin-left:auto}}
</style>
