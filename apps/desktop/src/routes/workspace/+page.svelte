<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { WorkspaceShell } from "@prismatik/ui";
  import ExperiencesNav from "$lib/ExperiencesNav.svelte";
  import HistoryPanel from "../../components/HistoryPanel.svelte";
  import SurfacePanel from "../../components/SurfacePanel.svelte";
  import StrategyPanel from "../../components/StrategyPanel.svelte";
  import Assistant from "../../components/Assistant.svelte";
  import RuleMonitor from "../../components/RuleMonitor.svelte";
  import PaperDesk from "../../components/PaperDesk.svelte";
  import PerformanceDesk from "../../components/PerformanceDesk.svelte";
  import Watchlists from "../../components/Watchlists.svelte";
  import {watchFavorites,toggleFavorite} from "$lib/watchlists";
  import CommandCenter from "../../components/CommandCenter.svelte";
  import StrategyArena from "../../components/StrategyArena.svelte";
  import NewsStudy from "../../components/NewsStudy.svelte";
  import {studyLink} from "$lib/context";
  import RiskLab from "../../components/RiskLab.svelte";
  import { DeskMonitor } from "$lib/monitor.svelte";
  import { fresh } from "$lib/intelligence";
  import OpportunityScanner from "../../components/OpportunityScanner.svelte";
  import type {PaperRule} from "$lib/paperSignal";
  import CostSurface from "../../components/CostSurface.svelte";
  import type {StrategyResult} from "$lib/strategy";
  import MarketScene from "../../components/MarketScene.svelte";
  import BarPanel from "../../components/BarPanel.svelte";
  import Watchlist from "../../components/Watchlist.svelte";
  import { selected, deskLink } from "$lib/selection";
  import AlpacaSetup from "../../components/AlpacaSetup.svelte";

  import { feeds, requestSnapshot, issues, type Issue } from "$lib/feed";
  import { instruments, sources, maxAge, intervals, stamp, utc, type Snapshot, type Market } from "$lib/markets";

  const market = $derived<Market>(page.url.searchParams.get("market")==="stocks" ? "stocks" : "crypto");
  const stocks = $derived(market==="stocks");
  const setup = $derived(stocks && page.url.searchParams.get("setup")==="alpaca");
  const assets = $derived(instruments.filter(i=>i.market===market));
  const asset = $derived(assets.find(i=>i.symbol===page.url.searchParams.get("asset")) ?? assets[0]);
  const source = $derived(sources[market]);
  const lab=$derived(page.url.searchParams.get("view")==="strategy"&&!setup);
  const performance=$derived(page.url.searchParams.get("view")==="performance");
  const lists=$derived(page.url.searchParams.get("view")==="watchlists");
  const scanner=$derived(page.url.searchParams.get("view")==="scanner");
  const command=$derived(page.url.searchParams.get("view")==="command"||!page.url.searchParams.has("market")&&!page.url.searchParams.has("view"));
  const arena=$derived(page.url.searchParams.get("view")==="arena");
  const news=$derived(page.url.searchParams.get("view")==="news");
  const risk=$derived(page.url.searchParams.get("view")==="risk");
  const multi=$derived((command||lists||scanner||arena||risk||news)&&!setup);
  const monitor=new DeskMonitor();
  const paper=$derived(page.url.searchParams.get("view")==="paper"||performance||scanner);
  const mode=$derived(command?"&view=command":arena?"&view=arena":risk?"&view=risk":lab?"&view=strategy":performance?"&view=performance":scanner?"&view=scanner":paper?"&view=paper":"");
  const spatial = $derived(page.url.searchParams.get("view")==="surface"&&!setup);
  const requested=$derived(Number(page.url.searchParams.get("interval")));
  const interval=$derived(intervals.includes(requested)?requested:5);
  const url = (symbol:string, period=interval, view=spatial) => "/workspace?market="+market+"&asset="+symbol+"&interval="+period+(view?"&view=surface":mode);
  function selectPaper(symbol:string){
    const instrument=instruments.find(item=>item.symbol===symbol);
    if(instrument)void goto("/workspace?market="+instrument.market+"&asset="+symbol+"&interval="+interval+"&view=paper");
  }
  const select=(period:number)=>void goto(url(asset.symbol,period),{noScroll:true,keepFocus:true});
  const toSurface=$derived(url(asset.symbol,interval,!spatial));
  let focus=$state(false);
  let averages=$state(true);
  let cost=$state(5);
  let rule=$state<StrategyResult["id"]>("trend");
  let paperRule=$state<PaperRule>("trend");
  let paperAI=$state(false);
  let paperBudget=$state<number|undefined>(1000);
  let chartTime=$state<number|null>(null);
  let surfaceTime=$state<number|null>(null);
  let tapeTime=$state<number|null>(null);
  let mapTime=$state<number|null>(null);
  const linked=$derived(tapeTime??mapTime??chartTime??surfaceTime);
  let assistant=$state.raw<Assistant>();
  let evidence=$state<HTMLDialogElement>();
  $effect(()=>{
    const current=asset, scope=market, period=interval;
    selected.update(s=>({...s,market:scope,[scope]:current,interval:period}));
  });
  $effect(()=>{
    void spatial;
    void lab;
    void paper;
    void asset;
    void interval;
    void setup;
    focus=false;
    chartTime=surfaceTime=tapeTime=mapTime=null;
  });
  const setting = $derived($feeds[market]);
  let candles = $state(true);
  let visible = $state(false);
  let now = $state(0);
  let issue = $state<Issue|null>(null);
  let response = $state.raw<Snapshot|null>(null);
  let restart = $state(0);
  let pending = $state(false);
  let saved = $state<string[]>([]);
  let ephemeral = $state(false);

  const shared=$derived(multi||monitor.following&&!setup&&(!paper||performance));
  const collecting=$derived(visible&&!lists&&shared&&!monitor.paused);
  $effect(()=>monitor.connect(collecting,interval,$feeds,t=>now=t));
  const snapshots=$derived(fresh(monitor.samples,interval,now));
  const sharedSample=$derived(monitor.samples[asset.symbol]);
  const current=$derived(shared? snapshots.find(s=>s.asset===asset.symbol)??null:response);
  const stale = $derived(current && now-current.evidence[0].observedAt>=maxAge);
  const data = $derived(setting && !multi && !setup && !stale && current?.asset===asset.symbol && current.interval===interval ? current : null);
  const focused=$derived(focus&&!spatial&&!lab&&!paper&&!!data);
  const quotes = $derived(data?.quotes ?? []);
  const health = $derived(setup ? "Setup" : !setting ? "Off" : !visible||shared&&monitor.paused ? "Paused" :
    data ? "Updated "+utc(data.retrievedAt)+" UTC" : issue||stale ? "Disconnected" : "Connecting");

  onMount(()=>{
    function visibility() { now=Date.now(); visible=!document.hidden; }
    visibility();
    document.addEventListener("visibilitychange",visibility);
    const timer=setInterval(()=>{now=Date.now();},1000);
    const stopStars=watchFavorites((symbols,temporary)=>{saved=symbols;ephemeral=temporary;});
    return ()=>{stopStars();document.removeEventListener("visibilitychange",visibility);clearInterval(timer);};
  });
  function star(symbol:string) {
    toggleFavorite(symbol);
  }

  $effect(()=>{
    const instrument=asset, period=interval;
    void restart;
    issue=null;
    pending=false;
    response=null;
    if(!visible || !setting || setup) return;
    if(shared){
      if(!multi&&typeof sharedSample==="string")issue=sharedSample;
      return;
    }
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let failures=0;
    async function poll(){
      pending=true;
      const result=await requestSnapshot(instrument,period,controller.signal);
      if(controller.signal.aborted) return;
      pending=false;
      now=Date.now();
      if(typeof result==="string"){
        response=null;
        issue=result;
        if(!["busy","unavailable","data"].includes(result)) return;
        failures++;
        timer=setTimeout(poll,Math.min(60000,(result==="busy"?2000:8000)*2**Math.min(failures-1,5)));
      } else {
        failures=0;
        issue=null;
        response=result;
        timer=setTimeout(poll,15000);
      }
    }
    void poll();
    return ()=>{ controller.abort(); clearTimeout(timer); };
  });
  function closeSetup(connect=false){
    if(connect){void goto("/workspace/integrations?provider=alpaca");return;}
    void goto(url(asset.symbol),{replaceState:true,noScroll:true});
  }
  function key(e:KeyboardEvent){
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.repeat||e.isComposing||document.querySelector('dialog[open],[role="dialog"]')||
      (e.target as HTMLElement)?.closest("input,textarea,select,[contenteditable=true],[role=slider]"))return;
    if(e.key==="Escape"){if(focused)focus=false;else if(spatial||lab||paper||multi)void goto(deskLink($selected));return;}
    if(setup||multi)return;
    if(e.key==="["||e.key==="]"){
      e.preventDefault();
      const next=(assets.indexOf(asset)+(e.key==="]"?1:-1)+assets.length)%assets.length;
      void goto(url(assets[next].symbol),{noScroll:true});
    }
    if(!data||paper)return;
    if(e.key.toLowerCase()==="f"&&!spatial&&!lab)focus=!focus;
    if(e.key.toLowerCase()==="c"&&!spatial&&!lab)candles=!candles;
    if(e.key.toLowerCase()==="m"&&!spatial&&!lab)averages=!averages;
    if(e.key==="3") void goto(toSurface,{noScroll:true});
  }
</script>

<svelte:window onkeydown={key}/>
<!-- The sign-in window can hide this tab, which clears all visible market data. -->
{#if lab}<Assistant bind:this={assistant} {rule}/>{/if}
<svelte:head><title>{lists?"Watchlists":news?"News impact":command?"Intelligence center":arena?"Strategy arena":risk?"Account risk":scanner&&!setup?"Opportunity scanner":asset.symbol+" · "+(stocks?"US stocks":"Crypto")} · PRISMATIK</title></svelte:head>

<WorkspaceShell>
  {#snippet sidebar()}<ExperiencesNav active={stocks?"equity":"crypto"} />{/snippet}
  {#snippet status()}
    <nav class="markets" aria-label="Asset class">
      <a href={deskLink($selected,"crypto",spatial)+(multi?"":mode)} aria-current={!stocks&&!multi?"page":undefined}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m10 2 7 4v8l-7 4-7-4V6Zm-3 8 3-3 3 3-3 3Z"/></svg>Crypto
      </a>
      <a href={deskLink($selected,"stocks",spatial)+(multi?"":mode)} aria-current={stocks&&!multi?"page":undefined}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 6 10 2l8 4ZM5 9v6m5-6v6m5-6v6M2 18h16"/></svg>US stocks
      </a>
    </nav>
  {/snippet}

  <div class="desk" class:focused class:spatial class:lab={lab||paper||multi}>
    <div class="context">
      {#if (paper||multi)&&!setup}
      <nav class="paper-tabs" aria-label="Paper workspace">
        <a href={deskLink($selected)+"&view=command"} aria-current={command?"page":undefined}>Overview</a>
        <a href={deskLink($selected)+"&view=watchlists"} aria-current={lists?"page":undefined}>Lists</a>
        <a href={deskLink($selected)+"&view=paper"} aria-current={!performance&&!multi?"page":undefined}>Paper</a>
        <a href={deskLink($selected)+"&view=scanner"} aria-current={scanner?"page":undefined}>Scanner</a>
        <a href={deskLink($selected)+"&view=arena"} aria-current={arena?"page":undefined}>Arena</a>
        <a href={studyLink("gdelt-us-stocks")} aria-current={news?"page":undefined}>News</a>
        <a href={deskLink($selected)+"&view=risk"} aria-current={risk?"page":undefined}>Risk</a>
        <a href={deskLink($selected)+"&view=performance"} aria-current={performance?"page":undefined}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 17V9m5 8V4m5 13v-6m5 6V2"/></svg>Performance
        </a>
      </nav>
      {:else}
      <div class="trail">
        <strong>{paper?"Paper trading":lab?"Strategy lab":spatial?"3D View":"Markets"}</strong><span>/</span>
        <span>{stocks?"US stocks":"Crypto"}</span><span>/</span>
        <b>{asset.symbol}{stocks||lab||spatial||paper?"":"/USD"}</b>
      </div>
      {/if}
      {#if !news&&(lab || spatial || multi || (paper&&!setup))}
        <div class="intervals" role="group" aria-label="Bar interval">
          {#each intervals as t}<button aria-pressed={interval===t} onclick={()=>select(t)}>{t===60?"1h":t+"m"}</button>{/each}
        </div>
      {/if}
      <div class="source">
        {#if multi}
          {#if monitor.paused&&!scanner}<button class="resume" onclick={()=>monitor.paused=false}>Resume</button>{/if}
          <a class="manage" href="/workspace/integrations"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 5h6m4 0h6M2 15h10m4 0h2"/><circle cx="10" cy="5" r="2"/><circle cx="14" cy="15" r="2"/></svg>Feeds</a>
        {:else}
        <span class="health" class:ok={!!data} class:warn={!!issue} role="status"><i></i>{health}</span>
        {#if data}
          <button title="Inspect source records" aria-label="Source records" class="proof" onclick={()=>evidence?.showModal()}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2 17 5v5q0 4-7 8-7-4-7-8V5Zm-3 8 2 2 4-4"/></svg>
          </button>
        {/if}
        {#if !setup}<a class="manage" href={"/workspace/integrations?provider="+(stocks?"alpaca":"kraken")}>Feeds ↗</a>{/if}
        {/if}
      </div>
    </div>
    <div hidden={!arena||setup}>
      <StrategyArena {snapshots} {interval} {collecting} {now} paper={monitor.account}/>
    </div>
    {#if lists&&!setup}
      <Watchlists/>
    {:else if command&&!setup}
      <CommandCenter {monitor} {interval} {now} {saved} {star}/>
    {:else if news&&!setup}
      <NewsStudy {now} {collecting} {snapshots} standalone/>
    {:else if risk&&!setup}
      <RiskLab {snapshots} {now} account={monitor.account} onchange={a=>monitor.accept(a)}/>
    {:else if arena&&!setup}
      {#if !snapshots.length}
        <div class="hint" role="status">{monitor.problem("crypto")||monitor.problem("stocks")||"Enable feeds and keep this view open for new observations."}
          <button onclick={()=>monitor.revision++}>Retry</button>
        </div>
      {/if}
    {:else if scanner&&!setup}
      <OpportunityScanner {interval} {now} {visible} initial={asset.symbol} updateAccount={a=>monitor.accept(a)}
        bind:paused={monitor.paused} samples={monitor.samples} loading={monitor.loading} retry={()=>monitor.revision++}/>
    {:else if performance&&!setup}
      <PerformanceDesk {asset} {data} {interval} select={s=>void goto(url(s),{noScroll:true})}
        paperLink={deskLink($selected)+"&view=paper"} labLink={deskLink($selected)+"&view=strategy"}
        review={ai=>{paperAI=ai;selectPaper(asset.symbol);}}
        feedMessage={issue||stale?issues[issue??"data"]:!setting?source+" is off.":"Checking market observations…"}
        setup={url(asset.symbol)+"&setup=alpaca"}
        retryLabel={!setting?"Manage feeds":issue||stale?"Retry":""}
        retry={()=>{if(!setting)void goto("/workspace/integrations");else if(shared)monitor.revision++;else restart++;}}/>
    {:else if paper&&!setup}
      {#key asset.symbol+":"+interval}
        <PaperDesk {asset} {data} {interval} {now} select={selectPaper}
          bind:rule={paperRule} bind:ai={paperAI} bind:budget={paperBudget}
          setup={url(asset.symbol)+"&setup=alpaca"}
          feedMessage={issue||stale?issues[issue??"data"]:!setting?source+" is off. Connect a feed for simulated orders.":"Checking market observations…"}
          retryLabel={!setting?"Manage feeds":issue||stale?"Retry":""}
          retry={()=>{if(!setting)void goto("/workspace/integrations");else restart++;}}/>
      {/key}
    {:else}
    <div class="grid" class:hasData={!!data}>
      <div class="panel main">
        {#if setup}
          <AlpacaSetup {asset} {interval} cancel={()=>closeSetup()} finish={()=>closeSetup(true)}/>
        {:else if data}
          {#if lab}
            <RuleMonitor {data} {now} bind:selected={rule}/>
            <StrategyPanel {data} onAssistant={()=>assistant?.open()} bind:cost bind:selected={rule}/>
            <CostSurface {data} {rule} bind:cost/>
          {:else if spatial}
            <SurfacePanel {data} expanded link={toSurface} external={tapeTime??mapTime} inspect={t=>surfaceTime=t}/>
          {:else}
            <HistoryPanel {asset} {data} {select} bind:candles bind:averages external={surfaceTime??tapeTime??mapTime}
              inspect={t=>chartTime=t} focus={focused} expand={()=>focus=!focus}/>
          {/if}
        {:else}
          <div class="empty">
            {#if issue || !setting || stale}
              <div class="orb"><MarketScene/></div>
            {/if}
            <div class="copy">
              <span class="eyebrow">{source} &nbsp; / &nbsp; {stocks?"US equities":"USD spot"}</span>
              <h1>{stocks && (!setting || issue==="credentials") ? "Connect US stocks" : !setting ? "Kraken is off" : issue || stale ? "Feed unavailable" : "Connecting to "+source+"…"}</h1>
              {#if issue || stale}
                <p>{issues[issue??"data"]}</p>
              {:else if !setting}
                <p>{stocks?"Use Alpaca paper keys to explore US stocks and ETFs on the Investors Exchange.":"Enable Kraken for public USD spot quotes, price history and volume. No account or API key required."}</p>
              {:else}
                <p>Checking {asset.symbol} bars and watchlist timestamps.</p>
              {/if}
              <div class="options">
                {#if stocks && (!setting || issue)}<a class="primary" href={url(asset.symbol)+"&setup=alpaca"}>Set up Alpaca IEX →</a>{/if}
                {#if !setting}
                  <a class:primary={!stocks} href={"/workspace/integrations?provider="+(stocks?"alpaca":"kraken")}>Manage feed →</a>
                {:else if shared&&monitor.paused}
                  <button onclick={()=>monitor.paused=false}>Resume</button>
                {:else if issue || stale}
                  <button onclick={()=>{if(shared)monitor.revision++;else restart++;}} disabled={pending}>Retry</button>
                {/if}
                {#if setting && issue}<a href="/workspace/integrations">Manage feeds</a>{/if}
              </div>
            </div>
          </div>
        {/if}
      </div>
      {#if !focused && (!lab || !data)}
        <div class="panel watch">
          {#key market}
            <Watchlist {assets} {asset} {quotes} {saved} {ephemeral} {star} url={s=>url(s)+(setup?"&setup=alpaca":"")}/>
          {/key}
        </div>
        {#if data}
          {#if !spatial}
            <div class="panel surface">
              <SurfacePanel {data} expanded={false} link={toSurface} external={tapeTime??mapTime??chartTime} inspect={t=>surfaceTime=t}/>
            </div>
          {/if}
          <div class="panel tape">
            <BarPanel {data} external={linked} inspect={t=>tapeTime=t}/>
          </div>
          <div class="panel map">
            <BarPanel {data} external={linked} map inspect={t=>mapTime=t}/>
          </div>
        {/if}
      {/if}
    </div>
    {/if}
    {#if lab && data}
      <nav class="instruments" aria-label="Choose strategy instrument">
        {#each assets as a}
          <a href={url(a.symbol)} aria-current={asset===a?"true":undefined}>{a.symbol}</a>
        {/each}
        {#if rule!=="hold"}
          <a href={deskLink($selected)+"&view=watchlists"} aria-current={lists?"page":undefined}>Lists</a>
        <a href={deskLink($selected)+"&view=paper"} onclick={()=>{if(rule!=="hold"){paperRule=rule;paperAI=false;}}}>Review in Paper ↗</a>
        {/if}
        <a href={deskLink($selected)}>Back to markets ↗</a>
      </nav>
    {/if}
    {#if data}
      <footer>
        <button class="proof" onclick={()=>evidence?.showModal()}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 11h3l3-8 4 14 3-9 2 3h2"/></svg>
          {source} · {data.bars.length} bars · {shared?"Market sweep":"15s refresh"}
        </button>
        <span>{stocks?"IEX only · last trade may predate retrieval":"Change from UTC open · no ticker trade timestamp"}</span>
        <span class="keys"><kbd>[</kbd><kbd>]</kbd> Symbol {#if !paper}&nbsp; <kbd>3</kbd> Surface {#if !spatial&&!lab} &nbsp; <kbd>F</kbd> Focus &nbsp; <kbd>C</kbd> Chart{/if}{/if}</span>
      </footer>
      <dialog bind:this={evidence} aria-label="Source records">
        <header><h2>{asset.symbol} · Source records</h2><button onclick={()=>evidence?.close()} aria-label="Close">×</button></header>
        <p>{source} · {data.interval} minute bars · {stocks?"IEX only. Latest trades can predate retrieval.":"Kraken tickers report no trade time. The final bar is still forming."} Watchlist and bar observations can differ.</p>
        {#each data.evidence as row,i}
          <div>
            <b>{i?"Price history":"Watchlist"} · {stamp(row.observedAt)}</b>
            <code>{row.path}</code><code>Hash {row.hash}</code>
          </div>
        {/each}
        <p>Prices stay in memory. The local log retains request metadata, timestamps and hashes.</p>
        <a href="/workspace/integrations">Manage data feeds →</a>
      </dialog>
    {/if}
  </div>
</WorkspaceShell>
<style>
  .desk { --gap:10px; padding:0 14px; margin:auto; max-width:2320px; }
  .markets,.markets a,.context,.trail,.source,.health,.proof,.options,footer,.keys,dialog header,.instruments,.intervals {display:flex;align-items:center;}
  .markets {gap:4px;}
  .markets a {gap:7px; min-height:33px; padding:0 13px; border-radius:5px; font:500 13px var(--font-sans); color:var(--color-text-secondary); white-space:nowrap;}
  .markets a[aria-current],.instruments [aria-current],.intervals button[aria-pressed=true] { background:var(--color-brand-primary-soft);color:var(--color-brand-primary); }
  svg { width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round; }
  a { color:inherit; text-decoration:none; }
  button { background:none; border:0; color:inherit; cursor:pointer; padding:0; }
  button:hover,a:hover,.markets a:hover {color:var(--color-brand-primary);}
  button:disabled { opacity:.6; }
  .context { min-height:51px;gap:18px; }
  .paper-tabs,.paper-tabs a{display:flex;align-items:center;gap:7px;}
  .paper-tabs{gap:2px;}
  .paper-tabs a{padding:8px 11px;border-radius:6px;font:550 13px var(--font-sans);color:var(--color-text-secondary);}
  .paper-tabs [aria-current]{color:var(--color-brand-primary);background:var(--color-brand-primary-soft);}
  .hint{padding:12px;font-size:13px;color:var(--color-text-secondary)}.hint button,.resume{color:var(--color-brand-primary);margin-left:10px}
  @media(max-width:1170px){
    .context:has(.paper-tabs){flex-wrap:wrap;gap:5px;padding-block:6px;}
    .paper-tabs a{padding:6px 8px;font-size:12px;}
    .paper-tabs+.intervals{margin-left:auto;}
    .context:has(.paper-tabs) .health{display:none;}
  }
  @media(max-width:740px){
    .paper-tabs{width:100%;overflow:auto;}
    .paper-tabs a{flex:1;justify-content:center;white-space:nowrap;}
    .paper-tabs+.intervals{margin-left:0;}
  }
  @media(max-width:480px){
    .paper-tabs a{font-size:11px;padding-inline:4px;}
    .paper-tabs svg{display:none;}
    .context:has(.paper-tabs) .intervals button{padding:6px 5px;}
    .context:has(.paper-tabs) .source :global([role=switch]){font-size:11px;padding-inline:6px;gap:4px;}
    .context:has(.paper-tabs) .source :global([role=switch] svg){display:none;}
  }
  .trail {gap:11px; color:var(--color-text-tertiary); font-size:13px; }
  .trail strong {color:var(--color-text-primary);font-size:16px;letter-spacing:-.02em;font-weight:600;}
  .trail b {color:var(--color-text-secondary);font:500 12px var(--font-mono);}
  .trail span:nth-child(even) {color:var(--color-border-strong);}
  .source { margin-left:auto; gap:12px; }
  .manage{display:flex;align-items:center;gap:6px;border:1px solid var(--color-border-default);color:var(--color-text-secondary);background:var(--color-surface-1);border-radius:6px;padding:6px 10px;font-size:12px}
  .health { font:11px var(--font-mono);gap:8px;color:var(--color-text-tertiary); }
  .health i {width:6px;height:6px;border-radius:50%;background:currentColor;box-shadow:0 0 0 4px color-mix(in srgb,currentColor 10%,transparent);}
  .health.ok i {color:var(--color-up);}
  .health.warn {color:var(--color-warning);}
  .proof {gap:6px;color:var(--color-text-secondary);}
  .source .proof {border-left:1px solid var(--color-border-default);padding-left:12px;}
  .grid { display:grid;gap:var(--gap);grid-template-columns:minmax(0,1.75fr) minmax(242px,1fr) clamp(328px,26.5vw,485px); }
  .grid.hasData {grid-template-rows:minmax(max-content,1fr) minmax(205px,28vh); min-height:calc(100dvh - 142px);}
  .panel { min-width:0;border-radius:8px;background:var(--color-surface-1);border:1px solid var(--color-border-default); }
  .main {grid-column:span 2;min-height:394px;overflow:hidden;}
  .watch {min-height:0;}
  .surface {background:radial-gradient(ellipse at center bottom,var(--color-brand-primary-soft),transparent 85%),var(--color-surface-1);}
  .focused .grid,.lab .grid.hasData {display:flex; flex-direction:column;}
  .focused .main,.lab .main {flex:1; }
  .lab .grid.hasData {min-height:0;}
  .focused .main {height:calc(100dvh - 142px);flex:none;}
  .spatial .grid.hasData {grid-template-rows:1fr auto auto;}
  .spatial .hasData .main {grid-row:span 3;}
  .spatial .map,.spatial .tape {grid-column:3;}
  .intervals button,.instruments a { font-size:12px; font-weight:500; padding:5px 9px; border-radius:4px;color:var(--color-text-secondary); }
  .instruments {gap:6px;flex-wrap:wrap;margin-top:8px;}
  .instruments a:last-child {margin-left:auto;}
  footer {gap:18px;flex-wrap:wrap;min-height:37px; color:var(--color-text-tertiary);font:10.5px var(--font-mono);padding:5px 2px;}
  footer svg {color:var(--color-up);}
  .keys {gap:4px;margin-left:auto;}
  kbd {border:1px solid var(--color-border-default);background:var(--color-surface-1);border-radius:3px;font:10px var(--font-mono); text-align:center;min-width:17px;padding:1px;}
  .empty {position:relative;isolation:isolate;min-height:clamp(430px,65vh,820px);height:100%;display:grid;align-items:center;padding:clamp(26px,4vw,70px); background:radial-gradient(ellipse at 80% 55%,var(--color-brand-primary-soft),transparent 60%);}
  .orb {position:absolute;inset:2% -8% 2% 40%;z-index:-1;mask-image:linear-gradient(90deg,transparent,#000 40%);}
  .copy {max-width:375px;}
  .eyebrow { font:500 11px var(--font-mono);letter-spacing:.12em;text-transform:uppercase;color:var(--color-brand-primary); }
  h1 {font-size:clamp(27px,2.75vw,48px);line-height:1.08;letter-spacing:-.045em;margin:14px 0;}
  p {color:var(--color-text-secondary);line-height:1.6;}
  .empty p {max-width:33ch;font-size:15px;}
  .options {gap:8px;flex-wrap:wrap;margin-top:24px;}
  .options>* {border:1px solid var(--color-border-strong);border-radius:5px;background:var(--color-surface-solid);padding:9px 13px;font-size:13px;font-weight:500;}
  .options .primary {color:var(--color-surface-0);background:var(--color-brand-primary);border-color:transparent;font-weight:600;}
  dialog {width:min(540px,94vw);padding:22px;border:1px solid var(--color-border-strong);border-radius:10px;background:var(--color-surface-1);font-size:13px;}
  dialog::backdrop {background:#050613aa;backdrop-filter:blur(5px);}
  dialog header {justify-content:space-between;}
  h2 {margin:0;font-size:18px;}
  dialog button {font-size:22px;padding:0 5px;}
  dialog div {border-top:1px solid var(--color-border-default);padding:12px 0;}
  code {color:var(--color-text-secondary);font:11px var(--font-mono);display:block;overflow-wrap:anywhere;margin-top:6px;}
  dialog a {color:var(--color-brand-primary);}
  @media(max-width:1130px){.grid{grid-template-columns:minmax(0,1.7fr) 224px 302px;}.desk{padding-inline:10px;--gap:8px;}.keys{display:none;} }
  @media(max-width:960px){
    .grid,.spatial .grid{grid-template-columns:minmax(0,1fr) minmax(263px,33%);}
    .grid.hasData,.spatial .grid.hasData {grid-template-rows:minmax(440px,55vh) minmax(230px,30vh) auto;}
    .main,.spatial .hasData .main{grid-column:1;grid-row:auto;}
    .map,.spatial .map {grid-column:span 2;min-height:210px;}
    .spatial .tape{grid-column:1;}
    .spatial .map{grid-column:2;}
    .trail span,.trail b{display:none;}
    .lab .trail strong,.spatial .trail strong{display:none;}
    .lab .trail b,.spatial .trail b{display:inline;}
    .focused .main{height:75dvh;}
    footer{gap:4px 16px;}
  }
  @media(min-width:961px) and (max-height:775px){
    .context { min-height:42px; }
    .grid.hasData:not(.spatial .grid) {min-height:calc(100dvh - 127px);grid-template-rows:minmax(max-content,1fr) 194px;}
    .main { min-height:370px; }
    footer {min-height:31px; }
  }
  @media(max-width:760px){
    .grid,.grid.hasData,.spatial .grid,.spatial .grid.hasData {display:flex;flex-direction:column;}
    .desk{padding-inline:8px;}
    .main{min-height:0;}
    .watch{order:1;}
    .surface{order:2;min-height:225px;}
    .tape,.map{order:3;min-height:210px;}
    .context{gap:6px;min-height:45px;}
    .source{gap:8px;}
    .trail strong{font-size:14px;}
    .markets a{padding:0 9px;font-size:12px;gap:5px;}
    .health{font-size:10px;}
    .orb{opacity:.34;inset:0 -20% 0 10%;}
    .empty{min-height:320px;}
    .empty p{font-size:14px;}
    footer{padding-block:11px;}
    .spatial .main{min-height:0;}
    .instruments a{font-size:11px;padding-inline:6px;}
    .instruments a:last-child{margin:0;}
  }
  @media(max-width:600px){
    .markets svg{display:none;}
    .markets a{padding-inline:6px;}
  }
  @media(max-width:520px){
    .lab .trail,.spatial .trail{display:flex;}
    .lab .trail b,.spatial .trail b{font-size:11px;}
    .lab .context,.spatial .context{flex-wrap:wrap;row-gap:3px;padding-block:4px;}
    .lab .health,.spatial .health{display:none;}
    .source .proof {border:none;padding:0;}
  }
  @media(max-width:425px){.markets{gap:2px;}.markets a{font-size:11px;padding-inline:4px;}}
  @media(max-width:395px){.trail strong{font-size:12px;}.health{font-size:9px;}.health i{display:none;}.trail{display:none;}.context{justify-content:flex-end;}.source{margin-left:auto;}}
  @media(max-width:355px){.markets a{font-size:10px;padding-inline:2px;}}
</style>
