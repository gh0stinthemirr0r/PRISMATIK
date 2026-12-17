<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { feeds } from "$lib/feed";
  import { references } from "$lib/references";
  import {isNews,studyLink,newsIds} from "$lib/context";
  import USNews from "./USNews.svelte";
  import { formatReading,verified } from "$lib/feedPolicy";
  import { INTEGRATIONS } from "$lib/integrations";
  import { change, instruments, percent, stamp, usd, type Market } from "$lib/markets";
  import { dollars } from "$lib/paper";
  import type { DeskMonitor } from "$lib/monitor.svelte";
  import { fresh, observations, portfolio, type Frame } from "$lib/intelligence";
  import { rankQueue,scanRows } from "$lib/scanBoard";
  import { defaultLimits } from "$lib/scanner";
  import { coreSession } from "$lib/stockSessions";
  import { selected,deskLink } from "$lib/selection";
  import AssetMark from "./AssetMark.svelte";
  import PricePulse from "./PricePulse.svelte";
  import Galaxy from "./Galaxy.svelte";
  import Copilot from "./Copilot.svelte";
  import AgentPanel from "./AgentPanel.svelte";
  import MarketOrbit from "./MarketOrbit.svelte";

  let {monitor,now,interval,saved,star}:{monitor:DeskMonitor;now:number;interval:number;saved:string[];star:(s:string)=>void}=$props();
  let point=$state.raw<Frame|null>(null);
  let choice=$state("");
  let chart=$state("Orbit");
  let copilot=$state.raw<Copilot>();
  const requested=$derived(page.url.searchParams.get("research"));
  $effect(()=>{
    const symbol=requested;
    if(symbol&&instruments.some(a=>a.symbol===symbol)){
      choice=symbol;panel="";filter="All";copilot?.openWeb();
    }
  });
  let filter=$state("All");
  let customize=$state(false);
  let agentsOpen=$state(false);
  $effect(()=>{if(page.url.searchParams.get("agents")==="open")agentsOpen=true;});
  let panel=$state("");
  const panels=["Market","Copilot","Signals","Account"];
  let order=$state([...panels]);
  let fraction=$state(67);
  let drag="";
  let bus:BroadcastChannel|undefined;
  let workspace=$state("");
  let sync=$state(false);
  const key="prismatik:panels:v1";
  const marketList:Market[]=["crypto","stocks"];
  const at=$derived(point?.at??now);
  const samples=$derived(point?.samples??monitor.samples);
  const account=$derived(point?point.account:monitor.account);
  const snapshots=$derived(fresh(samples,interval,at));
  const tape=$derived(observations(snapshots,at));
  const book=$derived(portfolio(account,tape));
  const rows=$derived(scanRows(instruments.filter(i=>$feeds[i.market]),samples,interval,at,account,"consensus",defaultLimits,{}));
  const queue=$derived(rankQueue(rows));
  const assets=$derived(instruments.filter(t=>filter==="All"||filter==="★"&&saved.includes(t.symbol)||t.market===filter));
  const view=$derived(tape.filter(t=>assets.some(a=>a.symbol===t.symbol)));
  const focus=$derived(assets.find(a=>a.symbol===(choice||$selected[$selected.market].symbol))??assets[0]);
  const target=$derived(view.find(t=>t.symbol===focus?.symbol));
  const assetLink=$derived(focus?"/workspace?market="+focus.market+"&asset="+focus.symbol+"&interval="+interval:deskLink($selected));
  const rising=$derived(tape.filter(t=>change(t.quote)>0).length);
  const falling=$derived(tape.filter(t=>change(t.quote)<0).length);
  const root=$derived(deskLink($selected));
  const current=$derived(monitor.history.indexOf(point!));
  const jump=(name:string)=>root+"&view="+name;
  const money=(v:number|null|undefined)=>v==null?"—":dollars(v);
  const contexts=$derived(INTEGRATIONS.filter(p=>(!isNews(p.id)||p.id==="gdelt")&&$references[p.id as keyof typeof $references]?.on));
  function pick(s:string){
    if(!assets.some(t=>t.symbol===s))filter="All";
    choice=s;
    if(sync&&!point)bus?.postMessage({symbol:s,workspace});
  }
  $effect(()=>{if(point&&current===-1)point=null;});
  onMount(()=>{
    try{
      const prefs=JSON.parse(localStorage.getItem(key)??"null");
      if(prefs&&Array.isArray(prefs.order)&&prefs.order.length===4&&panels.every(p=>prefs.order.includes(p)))order=prefs.order;
      if(Number.isInteger(prefs?.fraction)&&prefs.fraction>=42&&prefs.fraction<=75)fraction=prefs.fraction;
    }catch{/* in-memory layout */}
    const args=new URLSearchParams(location.search);
    if(panels.includes(args.get("panel")??""))panel=args.get("panel")!;
    if(typeof BroadcastChannel==="undefined")return;
    workspace="prismatik:selection:v1";
    bus=new BroadcastChannel(workspace);
    sync=!!panel;
    bus.onmessage=e=>{
      const s=e.data?.symbol;
      if(sync&&!point&&e.data?.workspace===workspace&&instruments.some(a=>a.symbol===s)){
        choice=s;filter="All";
      }
    };
    return ()=>bus?.close();
  });
  function save(){
    try{localStorage.setItem(key,JSON.stringify({order,fraction}));}catch{/* Memory only. */}
  }
  function swap(a:string,b:string){
    if(!panels.includes(a)||!panels.includes(b))return;
    order=order.map(p=>p===a?b:p===b?a:p);
    save();
  }
</script>
<div class="command">
  <header class="title">
    <h1>Intelligence <span>center</span></h1>
    <div class="live" class:on={!point&&tape.length>0}>
      <i></i>{point?"REPLAY":monitor.paused?"PAUSED":tape.length?tape.length+" QUOTED":"STANDBY"}
    </div>
    <div class="actions">
      <a class="lists" href={jump("watchlists")}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 4h1m3 0h10M3 10h1m3 0h10M3 16h1m3 0h10"/></svg>Watchlists</a>
      <button aria-expanded={agentsOpen&&!point} disabled={!!point} onclick={()=>agentsOpen=!agentsOpen}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="4" r="2.4"/><circle cx="4" cy="15" r="2.4"/><circle cx="16" cy="15" r="2.4"/><path d="M9 6 5 13M11 6l4 7M7 15h6"/></svg>
        Agents · {monitor.findings.length}
      </button>
      <button title="Keep sweeping across market, strategy and performance views" aria-pressed={monitor.following} onclick={()=>monitor.following=!monitor.following}>Follow markets</button>
      <button aria-pressed={monitor.alerts} onclick={()=>monitor.toggleAlerts()} title="Desktop alerts for active monitoring agents">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 14h14l-2-3V8a5 5 0 0 0-10 0v3ZM8 17h4"/></svg>Alerts</button>
      <button aria-expanded={customize} onclick={()=>customize=!customize}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 3h16v14H2ZM12 3v14M2 11h10"/></svg>Layout</button>
    </div>
  </header>
  {#if agentsOpen&&!point}<AgentPanel {monitor} {saved} {rows} {pick}/>{/if}
  {#if customize}
    <div class="editor">
      {#if panel}<button onclick={()=>panel=""}>All panels</button>{/if}
      {#each order as name,i}
        <div draggable="true" ondragstart={()=>drag=name} ondragover={e=>e.preventDefault()} ondrop={e=>{e.preventDefault();swap(drag,name);}} role="group" aria-label={name+" placement"}>
          <button title="Move earlier" disabled={!i} onclick={()=>swap(name,order[i-1])}>←</button>{name}
          <button title="Move later" disabled={i===3} onclick={()=>swap(name,order[i+1])}>→</button>
          <a href={jump("command")+"&panel="+name} target="_blank" rel="noopener" onclick={()=>sync=true} title={"Open "+name+" in another window"}>↗</a>
        </div>
      {/each}
      <label>Width <input aria-label="Left column width" min="42" max="75" type="range" bind:value={fraction} onchange={save}/></label>
      {#if workspace}<label><input type="checkbox" bind:checked={sync}/> Link symbol selection</label>{/if}
      <button onclick={()=>{order=[...panels];fraction=67;save();}}>Reset</button>
    </div>
  {/if}
  {#if monitor.failure}<p class="warning">{monitor.failure} <button onclick={()=>monitor.revision++}>Retry account</button></p>{/if}
  {#if monitor.message}<p role="status">{monitor.message} <button onclick={()=>monitor.message=""}>Dismiss</button></p>{/if}
  {#each marketList as m}
    {#if !point&&$feeds[m]&&monitor.problem(m)}
      <p class="warning">{m==="crypto"?"Kraken":"Alpaca IEX"} · {monitor.problem(m)} <button onclick={()=>monitor.revision++}>Retry</button> <a href="/workspace/integrations">Feeds ↗</a></p>
    {/if}
  {/each}
  {#if !point&&!panel&&newsIds.some(id=>id!=="gdelt"&&$references[id]?.on)}<USNews {now}/>{/if}
  {#if contexts.length&&!point}
    <div class="contexts" aria-label="Dated context readings">
      {#each contexts as p}
        {@const ref=$references[p.id as keyof typeof $references]}
        <a href={isNews(p.id)?studyLink(p.id):"/workspace/integrations?provider="+p.id}>
          <small>{p.name} · {p.probe}</small>
          {#if ref?.reading&&verified(p.id,now,undefined,ref)}
            <b>{formatReading(ref.reading)}</b>
            <small>{ref.reading.asOf?"Source "+ref.reading.asOf:"Observation time only"}</small>
            <small>{p.id==="gdelt"?"Open BTC forecast study →":"Checked "+stamp(ref.reading.observedAt)}</small>
          {:else}<b>Refreshing…</b>{/if}
        </a>
      {/each}
    </div>
  {/if}
  <div class="metrics">
    <div><small>Market breadth</small><strong>{tape.length?rising+" ↑  "+falling+" ↓":"—"}</strong>
      <div class="breadth">{#each tape as t}<span class:up={change(t.quote)>0} class:down={change(t.quote)<0}></span>{/each}</div>
    </div>
    <div><small>Signal coverage</small><strong>{rows.filter(r=>r.signal).length}<em> / {rows.length}</em></strong><small>{interval}m · complete bars</small></div>
    <a href={jump("scanner")}><small>Rule candidates ↗</small><strong>{queue.length}</strong><small>Majority · default limits</small></a>
    <a href={jump("risk")}><small>Paper equity ↗</small><strong>{money(book?.equity)}</strong><small>{book?book.rows.length+" open positions":"Verifying ledger"}</small></a>
    <a href={jump("risk")}><small>Unrealized P&amp;L</small><strong class:up={(book?.open??0)>0} class:down={(book?.open??0)<0}>{money(book?.open)}</strong><small>Before exit costs</small></a>
  </div>
  {#if point}<p class="warning">Read-only replay · {stamp(at)} · Links open the live workspace. <button onclick={()=>point=null}>Return live</button></p>{/if}
  <div class="panels" class:single={!!panel} style:--width={fraction+"%"}>
    {#each (panel?[panel]:order) as name (name)}
    <section class:market={name==="Market"} class:assistant={name==="Copilot"}>
      {#if name==="Market"}
        <header class="plotHead">
          <div class="identity">
            <svg class="orbitIcon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><ellipse cx="12" cy="12" rx="12" ry="6" transform="rotate(-35 12 12)"/><ellipse cx="12" cy="12" rx="12" ry="6" transform="rotate(35 12 12)"/></svg>
            <h2>Cross-market map</h2>
            <select bind:value={filter} aria-label="Filter market map"><option value="All">All · {instruments.length}</option><option value="crypto">Crypto</option><option value="stocks">US stocks</option><option value="★">Starred</option></select>
          </div>
          <div class="toggle">{#each ["Orbit","Price","Galaxy"] as tab}<button aria-pressed={chart===tab} onclick={()=>chart=tab}>{tab}</button>{/each}</div>
        </header>
        {#if chart==="Orbit"&&assets.length}
          <MarketOrbit {assets} tape={view} focus={focus?.symbol??""} {pick}/>
        {:else}
        <div class="chart" class:galaxy={chart==="Galaxy"}>
          {#if target}
            {#if chart==="Price"}{#key target.symbol}<PricePulse row={target}/>{/key}
            {:else}<Galaxy tape={view} symbol={target.symbol} {pick}/>{/if}
          {:else}
            <div class="emptyText">
              <h2>{monitor.paused?"Market sweep paused":!assets.length?"No starred instruments":"Waiting for "+focus?.symbol+" data"}</h2>
              {#if monitor.paused}<button onclick={()=>monitor.paused=false}>Resume</button>
              {:else if !assets.length}<button onclick={()=>filter="All"}>Show all</button>
              {:else}<a href="/workspace/integrations">Review data feeds →</a>{/if}
            </div>
          {/if}
        </div>
        {#if target}<div class="caption">
          <small>{chart==="Price"?"Completed closes · UTC bar opens":"Return correlation to center · size by relative volume · drag to rotate"}</small>
        </div>{/if}
        {/if}
        {#if focus}
          <div class="focusStrip">
            <AssetMark symbol={focus.symbol} size={31}/>
            <div><a class="name" href={assetLink}>{focus.name} ↗</a>
              <small>{focus.symbol} · {focus.market==="crypto"?"Kraken":"Alpaca IEX"}{target?" · "+stamp(target.at).slice(11):" · No fresh quote"}</small></div>
            <button class="star" aria-pressed={saved.includes(focus.symbol)} aria-label={"Watch "+focus.symbol} onclick={()=>star(focus.symbol)}>{saved.includes(focus.symbol)?"★":"☆"}</button>
            {#if target}
              <strong>{usd(target.quote.price)}</strong>
              <b class:up={change(target.quote)>=0} class:down={change(target.quote)<0}>{percent(change(target.quote))}</b>
            {:else}
              <a class="feedLink" href={"/workspace/integrations?provider="+(focus.market==="stocks"?"alpaca":"kraken")}>Connect feed ↗</a>
            {/if}
            {#if copilot&&!point}<button class="researchBtn" onclick={()=>copilot?.openWeb()}>Research ↗</button>{/if}
          </div>
        {/if}
        {#if chart!=="Orbit"}<div class="tiles" class:five={view.length===5}>
          {#each view as item (item.symbol)}
            {@const v=change(item.quote)}
            <button aria-pressed={item===target} onclick={()=>pick(item.symbol)} style:--tone={v>=0?"var(--color-up)":"var(--color-down)"} style:--strength={Math.min(36,6+Math.abs(v)*5)+"%"}>
              <b>{item.symbol}</b><span>{percent(v)}</span>
            </button>
          {/each}
        </div>{/if}
      {:else if name==="Copilot"}
        <Copilot bind:this={copilot} {tape} {rows} symbol={focus?.symbol??$selected[$selected.market].symbol} {book} {pick} replay={!!point} now={at}/>
      {:else if name==="Signals"}
        <header><h2>Signal intelligence</h2><a href={jump("watchlists")}>Manage watchlists ↗</a><a href={jump("arena")}>Strategy arena ↗</a></header>
        {#each [...queue,...rows.filter(r=>r.status!=="eligible")] as r (r.symbol)}
          <div class="rule">
            <button onclick={()=>pick(r.symbol)} aria-pressed={r.symbol===target?.symbol}>{r.symbol}</button>
            <div class="votes">{#each ["Trend","Breakout","Reversion"] as rule,i}
              {@const v=r.signal?.rows[i]?.state}
              <span title={rule+" · "+(v??"Unavailable")} class:long={v==="long"}>{rule}</span>
            {/each}</div>
            <small class:up={r.status==="eligible"} title={r.reason}>{r.status==="eligible"?r.signal?.action:r.status==="steady"?r.held?"hold":"flat":r.status}</small>
            <a href={"/workspace?market="+r.asset.market+"&asset="+r.symbol+"&interval="+interval+"&view=scanner"} aria-label={"Inspect "+r.symbol+" in live scanner"}>Inspect ↗</a>
          </div>
        {/each}
        {#each instruments.filter(a=>!rows.some(r=>r.symbol===a.symbol)) as a}
          <div class="unquoted">
            <button class="star" aria-label={"Watch "+a.symbol} aria-pressed={saved.includes(a.symbol)} onclick={()=>star(a.symbol)}>{saved.includes(a.symbol)?"★":"☆"}</button>
            <AssetMark symbol={a.symbol} size={21}/>
            <button class="sym" aria-pressed={focus?.symbol===a.symbol} onclick={()=>pick(a.symbol)}>{a.symbol}</button>
            <span>{a.name}</span>
            <small>{a.market==="stocks"?"Alpaca IEX":"Kraken"}</small>
            <a href={"/workspace/integrations?provider="+(a.market==="stocks"?"alpaca":"kraken")}>Feed off ↗</a>
          </div>
        {/each}
        <small class="note">Highlighted rules target long. Select Inspect to see the exact thresholds and review eligible paper orders.</small>
      {:else}
        <header><h2>Paper account</h2><a href={jump("risk")}>Risk controls ↗</a></header>
        <div class="ledger">
          <div>Cash <b>{money(account?.cashCents)}</b></div>
          <div>Gross exposure <b>{money(book?.exposure)}</b></div>
          <div>Realized today · UTC <b>{money(account?.risk?.todayCents)}</b></div>
          <div>Realized drawdown <b>{money(account?.risk?.drawdownCents)}</b></div>
          {#if account?.risk?.blocked}<p class="warning">{account.risk.blocked}</p>{/if}
          <a href={jump("performance")}>Analyze decision history →</a>
        </div>
        <details><summary>Source evidence · {snapshots.length} instruments</summary>
          {#each snapshots as s}
            <p>{s.asset} · {s.provider}</p>
            {#each s.evidence as entry,i}<small>{i?"Bars":"Ticker"} · {stamp(entry.observedAt)}</small><code>{entry.hash}</code>{/each}
          {/each}
        </details>
      {/if}
    </section>
    {/each}
  </div>
  <footer>
    <button onclick={()=>{monitor.paused=!monitor.paused;point=null;}}>{monitor.paused?"Resume":"Pause"}</button>
    <label>Time machine <input type="range" min="0" max={Math.max(1,monitor.history.length-1)} disabled={monitor.history.length<2}
      value={point?current:monitor.history.length-1} oninput={e=>point=monitor.history[+e.currentTarget.value]}/></label>
    <button aria-pressed={!point} onclick={()=>point=null}>{point?stamp(at):"Live"}</button>
    <small>US core · {coreSession(at)} &nbsp; / &nbsp; Crypto · UTC open &nbsp; / &nbsp; US stocks · IEX daily open</small>
    <a href={"/workspace?market=stocks&setup=alpaca&interval="+interval+"&view=command"}>Set up IEX ↗</a>
  </footer>
</div>
<style>
  .command{display:grid;grid-template-columns:minmax(0,1fr);gap:11px;padding:1px 0 16px;--edge:var(--color-border-default);--ink:var(--color-text-secondary);--brand:var(--color-brand-primary);--panel:var(--color-surface-1);font-size:13px}
  header,.identity,.live,.actions,.toggle,button,footer,.editor,.editor div,label,.caption,.votes,.ledger div{display:flex;align-items:center;gap:8px}
  header,.caption,.ledger div{justify-content:space-between}
  .title{padding:0 1px 3px;justify-content:flex-start;gap:14px;flex-wrap:wrap}
  h1,h2,strong,b{margin:0;font-weight:600}
  h1{font-size:clamp(22px,2vw,32px);letter-spacing:-.047em;line-height:1.2}
  .command h1 span{color:var(--ink);font:400 1em var(--font-sans)}
  .command input[type=checkbox]{width:15px;height:15px;min-height:0;margin:0}
  .contexts{display:flex;gap:8px;overflow:auto}
  .contexts a{flex:1;display:grid;gap:3px;padding:10px 13px;min-width:210px;border:1px solid var(--edge);border-radius:8px;background:var(--panel)}
  .contexts b{font:500 17px var(--font-mono);color:var(--color-text-primary)}
  .live,small,em,code{color:var(--color-text-tertiary);font:400 11px var(--font-mono)}
  .live{font-size:10.5px;letter-spacing:.05em}
  i,.breadth span{background:currentColor;height:6px;width:6px;border-radius:100%}
  .live.on,.up{color:var(--color-up)}.down{color:var(--color-down)}
  .live.on i{box-shadow:0 0 9px currentColor}
  .actions{margin-left:auto}
  button,select,a{font:500 12px var(--font-sans);background:none;color:var(--ink);border:none;cursor:pointer;text-decoration:none}
  button,select{padding:6px 10px;border:1px solid var(--edge);border-radius:6px;background:var(--color-surface-solid);justify-content:center;white-space:nowrap}
  button:disabled{opacity:.55}
  button[aria-pressed=true],button[aria-expanded=true],button:hover{background:var(--color-brand-primary-soft);color:var(--brand);border-color:color-mix(in srgb,var(--brand) 40%,transparent)}
  svg{width:16px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round}
  a{color:var(--brand)}a:hover{text-decoration:underline}
  p{margin:0;color:var(--ink);padding:10px 15px;line-height:1.5}
  .warning{color:var(--color-warning);background:var(--panel);border-radius:6px}
  .warning button,p button{display:inline-flex;margin-left:8px}
  .metrics,section,.editor{border-radius:10px;border:1px solid var(--edge);background:var(--panel);min-width:0;overflow:hidden}
  .metrics{display:grid;grid-template-columns:repeat(5,1fr);background:linear-gradient(115deg,var(--color-brand-primary-soft),transparent 44%),var(--panel)}
  .metrics>*{display:grid;align-content:center;gap:4px;border-right:1px solid var(--edge);padding:12px clamp(12px,1.35vw,24px);color:inherit;min-width:0}
  .metrics a:hover{background:var(--color-surface-2);text-decoration:none}
  .metrics>*:last-child{border:0}
  .metrics small:first-child{color:var(--ink);font:500 12px var(--font-sans)}
  strong{font:500 clamp(18px,1.55vw,27px) var(--font-mono);letter-spacing:-.05em}
  em{font-size:16px}.breadth{display:flex;gap:4px;align-items:center;height:14px}
  .breadth span{border-radius:2px;flex:1;height:5px}
  .panels{display:grid;gap:11px;grid-template-columns:minmax(0,calc(var(--width) - 6px)) minmax(0,1fr)}
  section{container-type:inline-size}
  section>header{padding:14px 17px;flex-wrap:wrap}
  h2{font-size:16px;letter-spacing:-.018em}
  .market{display:flex;flex-direction:column}
  .chart{flex:1;position:relative;min-height:clamp(205px,26vh,390px)}
  .chart.galaxy{min-height:315px}
  .chart>:global(div){position:absolute;inset:0;height:auto}
  .emptyText{position:absolute;inset:0;display:grid;align-content:center;justify-items:start;gap:12px;padding:20px}
  .identity{gap:12px;flex-wrap:wrap}
  .name{color:inherit;font-size:15px;font-weight:600}
  
  .star{padding:3px 6px;border-color:transparent;background:none;font-size:16px}
  .toggle{padding:3px;border-radius:6px;gap:0;background:var(--color-surface-0)}
  .toggle button{padding:5px 10px;border:none;background:none}
  .caption{padding:7px 15px 0}
  .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:5px;padding:9px 14px 14px}
  .tiles button{flex-direction:column;gap:3px;padding:9px 4px;background:linear-gradient(130deg,color-mix(in srgb,var(--tone) var(--strength),transparent),color-mix(in srgb,var(--tone) 5%,transparent));border:1px solid color-mix(in srgb,var(--tone) 19%,transparent);color:var(--color-text-primary)}
  .tiles button[aria-pressed=true],.tiles button:hover{border-color:var(--tone)}
  .tiles span{color:var(--tone);font:500 12px var(--font-mono)}
  .rule{display:grid;grid-template-columns:62px 1fr 60px 60px;gap:10px;align-items:center;padding:7px 15px;border-top:1px solid var(--edge)}
  .rule>a{text-align:right}.rule>small{text-transform:capitalize}
  .votes{gap:4px}.votes span{flex:1;font:500 11px var(--font-sans);text-align:center;padding:4px;border-radius:4px;background:var(--color-surface-2);color:var(--color-text-tertiary)}
  .votes span.long{color:var(--color-chart-secondary);background:color-mix(in srgb,currentColor 12%,transparent)}
  .note{display:block;line-height:1.5;padding:10px 16px;font-family:var(--font-sans)}
  .ledger{display:grid;padding:0 17px;gap:0;color:var(--ink)}
  .ledger div{border-top:1px solid var(--edge);padding:10px 0}.ledger b{color:var(--color-text-primary);font:500 13px var(--font-mono)}
  .ledger a{margin-top:10px}
  details{color:var(--ink);margin:14px 17px;font-size:12px}summary{cursor:pointer}code{display:block;overflow-wrap:anywhere}
  footer,.editor{flex-wrap:wrap;gap:10px;color:var(--ink);font-size:12px}
  footer small{margin-left:auto}input{accent-color:var(--brand)}
  .editor{padding:10px}.editor div{cursor:grab;gap:5px}.editor button{padding:3px 6px}
  .panels.single{grid-template-columns:minmax(0,1fr)}.single .chart{min-height:48vh}
  @container (max-width:490px){.rule{grid-template-columns:55px 1fr 53px 50px;gap:4px;padding:6px 10px}.votes span{font-size:0;padding:0;height:7px}.identity{gap:7px}.tiles{grid-template-columns:repeat(auto-fit,minmax(70px,1fr))}}
  @media(max-width:1050px){.metrics small{font-size:10px}.metrics>*{padding:10px}.panels{grid-template-columns:minmax(0,1.65fr) minmax(0,1fr)}.actions{flex-wrap:wrap}}
  @media(max-width:460px){.actions svg{display:none}}
  @media(max-width:820px){.panels{grid-template-columns:minmax(0,1fr)}.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.metrics>*:nth-last-child(-n+2){display:none}.title{gap:8px}.actions{gap:5px}.actions button{font-size:11px;padding:5px 8px}footer small{margin:0}}
  @media(max-width:600px){.actions{margin:0}.metrics small:last-child,.breadth{display:none}.metrics small:first-child{font-size:11px}.metrics strong{font-size:16px}.command{gap:8px}.identity{gap:6px}.title{justify-content:space-between}.tiles span{font-size:11px}.tiles{padding:8px}.metrics>*{padding:8px}.live{font-size:9px}section>header{padding:12px}.chart.galaxy{min-height:270px}}
  @container (max-width:430px){
    .identity{gap:5px}
    .star{padding:1px 3px}.identity{flex:1;width:100%;justify-content:space-between}
    .plotHead{display:grid;grid-template-columns:1fr;gap:6px}.toggle{justify-self:end}.toggle button{padding:4px 9px}
    .tiles.five{grid-template-columns:repeat(5,minmax(0,1fr));gap:3px}.tiles.five span{font-size:10px}
    .tiles.five button{padding:7px 1px;font-size:11px}
  }

  .command{--panel:color-mix(in srgb,var(--color-surface-1) 86%,transparent);--edge:color-mix(in srgb,var(--light-ray) 9%,var(--color-border-default));gap:13px}
  .title h1{font-size:clamp(24px,2.25vw,40px);font-weight:600;letter-spacing:-.05em}
  .command h1 span{font-weight:500;letter-spacing:-.04em;background:linear-gradient(105deg,var(--light-core),var(--light-ray) 48%,var(--light-scatter));background-clip:text;color:transparent}
  .command .live{font:500 10px var(--font-mono);letter-spacing:.12em;border-left:1px solid var(--edge);padding:4px 0 4px 14px}
  .actions button{background:color-mix(in srgb,var(--panel) 68%,transparent);padding:8px 12px}
  .actions button:hover,.actions button[aria-expanded=true]{color:var(--light-ray);border-color:var(--light-ray)}
  .actions svg{color:var(--light-ray)}
  .actions .lists{display:flex;align-items:center;gap:7px;color:var(--light-ray);padding:7px 3px}
  .metrics,.panels>section{border-radius:14px;box-shadow:inset 0 1px color-mix(in srgb,var(--light-core) 5%,transparent),0 7px 25px #0000000b}
  .metrics{background:linear-gradient(107deg,color-mix(in srgb,var(--light-ray) 7%,transparent),transparent 55%,color-mix(in srgb,var(--light-split) 9%,transparent)),var(--panel)}
  .metrics>*{position:relative;gap:5px}
  .metrics>*:before{content:"";position:absolute;left:12%;top:0;width:60%;height:1px;background:linear-gradient(90deg,transparent,var(--light-ray),transparent);opacity:.55}
  .metrics>*:nth-child(even):before{background:linear-gradient(90deg,transparent,var(--light-scatter),transparent)}
  .panels{gap:13px;align-items:start}
  .panels>.market,.panels>.assistant{align-self:stretch}
  .panels>.market{border-color:color-mix(in srgb,var(--light-ray) 23%,var(--edge));background:linear-gradient(120deg,color-mix(in srgb,var(--light-ray) 6%,transparent),transparent 45%,color-mix(in srgb,var(--light-split) 8%,transparent)),var(--panel)}
  .panels>.assistant{border-color:color-mix(in srgb,var(--light-split) 30%,var(--edge));overflow:auto;max-height:max(455px,65vh)}
  .market header{border-bottom:1px solid var(--edge);padding:11px 16px}
  .orbitIcon{width:22px;color:var(--light-ray)}
  .identity select{background:var(--color-surface-0);font-size:11px;padding:5px 7px}
  .focusStrip,.unquoted{border-top:1px solid var(--edge);display:flex;align-items:center;gap:11px;padding:12px 16px}
  .unquoted{padding:7px 12px}
  .unquoted span{font-size:12px;color:var(--ink)}
  .unquoted small{margin-left:auto}
  .unquoted a{min-width:75px;text-align:right}
  .unquoted .sym{padding:4px 6px;border:0;background:transparent;color:var(--color-text-primary);font-family:var(--font-mono);font-weight:600}
  .unquoted .sym[aria-pressed=true]{color:var(--light-ray)}
  .focusStrip>div{flex:1}
  .focusStrip small{display:block;margin-top:3px;font-size:10.5px}
  .focusStrip button,.unquoted button{flex-shrink:0}
  .focusStrip .star{order:-1}
  .researchBtn,.feedLink{font-size:12px;color:var(--light-ray);white-space:nowrap}
  .researchBtn{background:color-mix(in srgb,var(--light-ray) 8%,transparent)}
  .star[aria-pressed=true]{color:var(--light-ray)}
  .toggle{border:1px solid var(--edge);border-radius:9px}
  .toggle button[aria-pressed=true]{background:color-mix(in srgb,var(--light-ray) 14%,transparent);color:var(--light-ray)}
  @container (max-width:525px){
    .focusStrip{gap:7px;padding:10px;flex-wrap:wrap}
    .focusStrip>div{min-width:100px}
    .focusStrip .star{order:0}
    .focusStrip .name{font-size:13px}
    .focusStrip small{font-size:10px}
    .unquoted span{display:none}
    .plotHead{display:flex;gap:8px}
    .plotHead .identity{width:auto;flex:1;min-width:185px}
    .identity h2{font-size:14px}
  }
  @media(max-width:820px){.panels>.assistant{max-height:none}.actions button{padding:6px 8px}.command .live{border-left:0;padding-left:2px}}
  @media(forced-colors:active){.command h1 span{color:CanvasText}}
</style>
