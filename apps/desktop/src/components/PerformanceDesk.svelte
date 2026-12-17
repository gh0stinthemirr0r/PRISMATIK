<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import { onMount } from "svelte";
  import { tabNonce } from "$lib/localTab";
  import { instruments, stamp, type Asset, type Snapshot } from "$lib/markets";
  import { dollars, paperErrors, paperNames, type PerformanceReport } from "$lib/paper";
  import { pairTrades, compareDeclines, summarize, type RoundTrip } from "$lib/paperPerformance";
  import PerformancePlot from "./PerformancePlot.svelte";
  import DecisionHistory from "./DecisionHistory.svelte";

  let {asset,data,interval,select,paperLink,labLink,review,setup,retry,retryLabel,feedMessage}:{
    asset:Asset; data:Snapshot|null; interval:number; select:(symbol:string)=>void;
    paperLink:string; labLink:string; review:(openai:boolean)=>void;
    setup:string; retry:()=>void; retryLabel:string; feedMessage:string;
  }=$props();
  let report=$state.raw<PerformanceReport|null>(null);
  let checked=$state(0);
  let busy=$state(false);
  let failure=$state("");
  let details=$state<HTMLDetailsElement>();
  let scope=$state("all");
  let days=$state(0);
  const lifetime=new AbortController();

  async function refresh(){
    if(busy)return;
    busy=true;
    failure="";
    try{
      const response=await terminalFetch("/__paper/performance",{
        method:"POST", headers:{"X-Prismatik-Tab":tabNonce()}, credentials:"omit", cache:"no-store",
        signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(65000)])
      });
      if(!response.headers.get("content-type")?.includes("application/json"))throw new Error("unavailable");
      const result=await response.json();
      if(!response.ok || result.error)throw new Error(result.error??"unavailable");
      report=result;
      checked=Date.now();
    }catch(e){
      report=null;
      const code=e instanceof Error?e.message:"";
      failure=Object.hasOwn(paperErrors,code)?paperErrors[code]:paperErrors.unavailable;
    }finally{busy=false;}
  }
  onMount(()=>{
    void refresh();
    function resume(){if(!document.hidden)void refresh();}
    document.addEventListener("visibilitychange",resume);
    return ()=>{lifetime.abort();document.removeEventListener("visibilitychange",resume);};
  });

  const rows=$derived(report?.performance??[]);
  // Resolve positions and subsequent fills across the complete book before
  // restricting the review period. A trade can open before the selected days.
  const roundTrips=$derived(pairTrades(rows));
  const declined=$derived(compareDeclines(rows));
  const from=$derived(days?checked-days*86400000:0);
  const symbols=$derived(new Set<string>(instruments.filter(i=>scope==="all"||i.market===scope||i.symbol===scope).map(i=>i.symbol)));
  const trades=$derived(roundTrips.filter(t=>symbols.has(t.entry.symbol)&&t.exit.at>=from));
  const opportunities=$derived(declined.filter(d=>symbols.has(d.decline.symbol)&&d.decline.at>=from));
  const total=$derived(summarize(trades));
  const mixed=$derived(trades.filter(t=>t.mixedExit).length);
  const engines=[{id:"logic",label:"Defined rules"},{id:"openai",label:"OpenAI"}] as const;
  const results=$derived(engines.map(engine=>{
    const entries=trades.filter(t=>t.entry.source===engine.id);
    const decisions=rows.filter(r=>symbols.has(r.symbol)&&r.source===engine.id&&r.at>=from);
    return {...engine,stats:summarize(entries),decisions:decisions.length,
      passed:decisions.filter(r=>r.status==="declined").length};
  }));
  const signed=(cents:number)=>(cents>0?"+":"")+dollars(cents);
  const pct=(n:number|null)=>n===null?"—":n.toFixed(2)+"%";
  const color=(n:number)=>n>0?"up":n<0?"down":"";
  let grouping=$state<"rule"|"model">("rule");
  const groups=$derived.by(()=>{
    const byLabel=new Map<string,RoundTrip[]>();
    for(const trade of trades){
      const r=trade.entry;
      const name=r.source==="logic"?"Defined rules":grouping==="rule"?"OpenAI":r.model??"OpenAI · Model missing";
      const label=grouping==="rule"?name+" · "+paperNames[r.rule]:name;
      const list=byLabel.get(label);
      if(list)list.push(trade);else byLabel.set(label,[trade]);
    }
    return Array.from(byLabel,([label,list])=>({label,stats:summarize(list),
      fees:list.reduce((n,t)=>n+t.feesCents,0)}));
  });
</script>

<div class="dashboard">
  <header class="tools">
    <div class="heading">
      <h1>Paper performance</h1>
      {#if report}
        <button class="verified" onclick={()=>{if(details){details.open=true;details.querySelector("summary")?.focus();details.scrollIntoView({block:"nearest"});}}}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2 17 5v5q0 4-7 8-7-4-7-8V5Zm-3 8 2 2 4-4"/></svg>
          {report.count} receipts · {report.positions.length} open
        </button>
      {/if}
    </div>
    <div class="filters">
      <select aria-label="Paper results scope" bind:value={scope}>
        <option value="all">All instruments</option>
        <option value="crypto">Crypto</option>
        <option value="stocks">US stocks</option>
        {#each instruments as a}<option value={a.symbol}>{a.symbol} · {a.name}</option>{/each}
      </select>
      <div class="period" role="group" aria-label="Review period">
        {#each [7,30,0] as range}
          <button aria-pressed={days===range} onclick={()=>days=range}>{range?range+"D":"All time"}</button>
        {/each}
      </div>
      <button class="refresh" aria-label="Refresh performance" title="Verify latest decisions" disabled={busy} onclick={refresh}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 8a6.5 6.5 0 1 0 .3 4M16 3v5h-5"/></svg>
      </button>
    </div>
  </header>
  {#if !report}
    <p class="box message" role="status">{failure||"Verifying the paper ledger…"}</p>
  {:else}
    <section class="box overview" aria-label="Filtered realized paper results">
      <div><small>Realized P&amp;L</small><strong class={color(total.netCents)}>{signed(total.netCents)}</strong></div>
      <div><small>Closed trades</small><strong>{total.closed}</strong></div>
      <div><small>Win rate</small><strong>{pct(total.winRatePct)}</strong></div>
      <div><small>Max drawdown</small><strong>{total.closed?dollars(total.maxDrawdownCents):"—"}</strong></div>
      <div><small>Mean return</small><strong>{pct(total.meanReturnPct)}</strong></div>
      <div title="Mean net return divided by the sample standard deviation per trade. Requires five or more trades with varied returns."><small>Mean / SD</small><strong>{total.meanOverSd?.toFixed(2)??"—"}</strong></div>
    </section>
    <div class="main">
      <PerformancePlot {asset} {data} {interval} {trades} hasHistory={!!roundTrips.length} {select}
        {paperLink} {labLink} {setup} {retry} {retryLabel} {feedMessage}/>
      <aside class="box breakdown">
        <h2>By entry method</h2>
        {#each results as item}
          {@const ai=item.id==="openai"}
          {@const stats=item.stats}
          <div class="method" class:ai>
            <div class="name">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d={ai?"M10 3Q11 11 19 12Q11 13 10 21Q9 13 1 12Q9 11 10 3ZM19 1v6m-3-3h6M20 16v4m-2-2h4":"M3 7h8m5 0h5M3 17h3m5 0h10M11 5h5v4h-5zM6 15h5v4H6z"}/>
              </svg>
              <b>{item.label}</b>
              {#if stats.closed}<strong class={color(stats.netCents)}>{signed(stats.netCents)}</strong>{/if}
            </div>
            {#if stats.closed}
              <dl>
                <dt>Closed / wins</dt><dd>{stats.closed} / {stats.wins}</dd>
                <dt>Max drawdown</dt><dd>{dollars(stats.maxDrawdownCents)}</dd>
                <dt>Mean return</dt><dd>{pct(stats.meanReturnPct)}</dd>
                <dt>Mean / SD</dt><dd>{stats.meanOverSd?.toFixed(2)??"—"}</dd>
              </dl>
            {:else}
              <p>{ai?"Ask a model to choose among three rule votes or abstain.":"Choose trend, breakout, mean reversion or a majority vote."}</p>
            {/if}
            <div class="actions">
              <small>{item.decisions} decisions · {item.passed} declined</small>
              <button aria-label={"Review "+asset.symbol+" with "+item.label} onclick={()=>review(ai)}>Review {asset.symbol} ↗</button>
            </div>
          </div>
        {/each}
        {#if total.closed}
          <p>{mixed} of {total.closed} trades changed method, rule or model at exit.</p>
        {:else if roundTrips.length}
          <p>No trades closed in this selection. Broaden the period or instrument filter.</p>
        {:else}
          <p>Results appear after an approved paper buy and sell in the same instrument.</p>
        {/if}
      </aside>
    </div>
    {#if trades.length}
      <section class="box attribution" aria-label="Trade attribution">
        <div class="tools">
          <h2>Entry breakdown</h2>
          <div class="period" role="group" aria-label="Group closed trades">
            <button aria-pressed={grouping==="rule"} onclick={()=>grouping="rule"}>By rule</button>
            <button aria-pressed={grouping==="model"} onclick={()=>grouping="model"}>By model</button>
          </div>
        </div>
        <div class="scroll">
          <table>
            <thead><tr><th scope="col">{grouping==="rule"?"Method · Rule":"Method or model"}</th>
              <th scope="col">Closed</th><th scope="col">Net P&amp;L</th><th scope="col">Fees</th>
              <th scope="col">Win rate</th><th scope="col">Max drawdown</th><th scope="col">Mean return</th><th scope="col">Mean / SD</th>
            </tr></thead>
            <tbody>
              {#each groups as group}
                {@const s=group.stats}
                <tr><th scope="row">{group.label}</th><td>{s.closed}</td>
                  <td class={color(s.netCents)}>{signed(s.netCents)}</td><td>{dollars(group.fees)}</td>
                  <td>{pct(s.winRatePct)}</td><td>{dollars(s.maxDrawdownCents)}</td><td>{pct(s.meanReturnPct)}</td>
                  <td>{s.meanOverSd?.toFixed(2)??"—"}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}
    <DecisionHistory {trades} {opportunities} root={report.root}/>
    <details class="box evidence" bind:this={details}>
      <summary>Calculation details · {report.count} verified receipts across all instruments</summary>
      <p>Each trade counts once, under its entry method, rule and model. The period filters by exit time or decline time. Open positions are excluded. Only recorded approvals, rejections and declines count as decisions.</p>
      <p>Realized P&amp;L includes slippage and both fees. Drawdown measures the largest fall in cumulative realized P&amp;L from its previous high, starting at zero within the filter. Wins have positive net P&amp;L.</p>
      <p>Mean return gives each trade equal weight. Mean / SD divides that mean by the sample standard deviation of trade returns. It needs five closed trades with varied returns. The ratio is per trade and unannualized. Entry selection and sizing can differ between methods.</p>
      <p>Local USD simulation · Checked {stamp(checked)} · Full ledger root</p>
      <code>{report.root}</code>
    </details>
  {/if}
</div>

<style>
  .dashboard{--line:1px solid var(--color-border-default);display:grid;gap:10px;grid-template-columns:minmax(0,1fr);min-width:0;font:13px var(--font-sans);padding-bottom:4px;}
  .box{min-width:0;background:var(--color-surface-1);border:var(--line);border-radius:9px;}
  .tools,.heading,.filters,.period,.name,.actions{display:flex;align-items:center;gap:9px;}
  .tools,.actions{justify-content:space-between;flex-wrap:wrap;}
  .tools{padding:4px 2px;}
  .heading{flex-wrap:wrap;gap:4px 15px;}
  h1,h2{margin:0;font-weight:600;letter-spacing:-.03em;}
  h1{font-size:clamp(19px,1.65vw,26px);}
  h2{font-size:16px;}
  svg{display:block;width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round;}
  button,select,.period{border:var(--line);border-radius:6px;background:var(--color-surface-1);color:var(--color-text-secondary);cursor:pointer;font:500 12px var(--font-sans);min-width:0;}
  select,.refresh{height:33px;padding:0 9px;}
  select{width:160px;}
  .period{padding:2px;gap:2px;}
  .period button,.actions button{background:transparent;border:0;padding:6px 10px;white-space:nowrap;}
  .period [aria-pressed=true]{background:var(--color-brand-primary-soft);color:var(--color-brand-primary);}
  button:hover,select:hover,summary:hover{color:var(--color-brand-primary);}
  .verified{display:flex;align-items:center;gap:5px;color:var(--color-text-tertiary);background:none;padding:3px 0;border:0;font-size:11px;}
  .verified svg{width:14px;height:14px;color:var(--color-up);}
  button:disabled{opacity:.45;}
  .overview{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px 0;background:linear-gradient(110deg,var(--color-brand-primary-soft),transparent 38%),var(--color-surface-1);padding:15px 0;}
  .overview>div{display:grid;gap:5px;padding:0 clamp(10px,1.5vw,26px);border-left:var(--line);}
  .overview>div:first-child{border:none;}
  small,dt{color:var(--color-text-tertiary);font-size:12px;}
  strong,dd,code{font:550 14px var(--font-mono);overflow-wrap:anywhere;}
  .overview strong{font-size:clamp(15px,1.46vw,25px);letter-spacing:-.045em;}
  .up{color:var(--color-up);}
  .down{color:var(--color-down);}
  .main{display:grid;grid-template-columns:minmax(0,1fr) clamp(315px,27vw,445px);gap:10px;}
  .breakdown{display:flex;flex-direction:column;gap:13px;padding:17px;}
  .method{--ink:var(--color-chart-secondary);padding:14px;border-radius:7px;border:1px solid color-mix(in srgb,var(--ink) 23%,var(--color-border-default));background:linear-gradient(120deg,color-mix(in srgb,var(--ink) 7%,transparent),transparent 95%);display:grid;gap:10px;flex:1;align-content:space-between;}
  .method.ai{--ink:var(--color-brand-primary);}
  .name{color:var(--ink);font-size:14px;}
  .name strong{margin-left:auto;}
  .actions button{font-size:12px;color:var(--ink);padding:4px 0;}
  .actions button:hover{text-decoration:underline;}
  .actions small{font-size:11px;}
  dl{margin:0;display:grid;grid-template-columns:1fr auto;align-items:baseline;gap:5px;}
  dd{margin:0;text-align:right;font-size:12px;}
  p{color:var(--color-text-secondary);line-height:1.5;margin:0;font-size:12px;}
  .message,.evidence{padding:14px 17px;}
  .attribution .tools{padding:12px 16px;}
  .scroll{overflow:auto;max-height:340px;}
  table{border-collapse:collapse;text-align:right;font:12px var(--font-mono);width:100%;white-space:nowrap;}
  th,td{border-top:var(--line);padding:11px 15px;}
  th{font:500 12px var(--font-sans);color:var(--color-text-secondary);}
  th:first-child{text-align:left;position:sticky;left:0;background:var(--color-surface-1);min-width:clamp(142px,28vw,235px);max-width:clamp(150px,25vw,390px);white-space:normal;overflow-wrap:anywhere;}
  tbody tr:hover,tbody tr:hover th{background:var(--color-surface-2);}
  tbody th{color:var(--color-text-primary);}
  summary{cursor:pointer;color:var(--color-text-secondary);font-size:12px;}
  details p{max-width:102ch;margin:9px 0;}
  code{font-size:11px;color:var(--color-text-tertiary);}
  @media(max-width:970px){
    .main{grid-template-columns:minmax(0,1fr);}
    .breakdown{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}
    .breakdown>h2,.breakdown>p{grid-column:1/-1;}
  }
  @media(max-width:700px){
    .overview{grid-template-columns:repeat(3,minmax(0,1fr));}
    .overview>div:nth-child(4){border:0;}
    .filters{gap:5px;max-width:100%;flex:1 1 325px;justify-content:flex-end;}
    .period button{padding-inline:7px;}
    select{flex:1;width:0;}
    .overview small{font-size:11px;}
  }
  @media(max-width:540px){
    th,td{padding:10px;}
    .breakdown{display:flex;padding:12px;gap:10px;}
    h1{font-size:19px;}
    .overview{padding:12px 0;}
  }
</style>
