<script lang="ts">
  import { dollars, quantityFor, type PaperAccount } from "$lib/paper";
  import { averageRange, observations, portfolio, shock } from "$lib/intelligence";
  import { usd, stamp, type Snapshot } from "$lib/markets";
  import type { Surface } from "$lib/surface";
  import RiskControls from "./RiskControls.svelte";
  import MarketScene from "./MarketScene.svelte";
  let {snapshots,account,now,onchange}:{snapshots:Snapshot[];account:PaperAccount|null;now:number;onchange:(a:PaperAccount)=>void}=$props();
  const tape=$derived(observations(snapshots,now));
  const book=$derived(portfolio(account,tape));
  const price=(v:number|null|undefined)=>v==null?"—":dollars(v);
  let crypto=$state(-10),stocks=$state(-5),symbol=$state(""),gap=$state(2),reward=$state(2),loss=$state(100),index=$state(-1);
  const axis=Array.from({length:41},(_,i)=>i-20);
  const model=$derived.by(():Surface|null=>{
    if(!book?.exposure)return null;
    const values=axis.flatMap(y=>axis.map(x=>shock(book!,x,y)!));
    return {rows:41,cols:41,bars:[],min:Math.min(...values),max:Math.max(...values),values,metric:"Return",breaks:[]};
  });
  const x=$derived(model&&index>=0?axis[index%41]:crypto);
  const y=$derived(model&&index>=0?axis[Math.floor(index/41)]:stocks);
  const impact=$derived(book?shock(book,x,y):null);
  const choice=$derived(tape.find(t=>t.symbol===symbol)??tape[0]);
  let basis=$state("percent");
  let multiple=$state(2);
  const sample=$derived(snapshots.find(s=>s.asset===choice?.symbol));
  const atr=$derived(sample?averageRange(sample,now):null);
  const plan=$derived.by(()=>{
    if(!choice||!account||!(reward>0&&reward<=20&&loss>0&&loss<=100000))return null;
    const p=choice.quote.price;
    const distance=basis==="percent"?p*gap/100:multiple>0&&multiple<=20&&atr?multiple*atr:0;
    if(!(distance>0&&distance<p))return null;
    const tail=choice.points.slice(-20);
    const peak=Math.max(p,...tail.map(v=>v.value));
    const max=Math.min(account.cashCents,account.risk?.limits.maxEntryCents??1000000)/100;
    const budget=Math.min(max,loss*p/distance);
    if(!Number.isFinite(budget))return null;
    return {stop:p-distance,target:p+distance*reward,trail:basis==="percent"?peak*(1-gap/100):peak-distance,budget:Math.floor(budget*100)/100};
  });
</script>
<div class="risk">
  <h1>Portfolio risk <small>Supervised paper account</small></h1>
  <RiskControls {onchange} observed={account}/>
  <section>
    <header><h2>Open exposure</h2><b>{price(book?.exposure)} marked</b><b>Unrealized {price(book?.open)}</b><b>Equity {price(book?.equity)}</b></header>
    {#if !account}<p>Waiting for the verified account.</p>
    {:else if !book?.rows.length}<p>No open paper positions. Positions appear here after you approve an entry.</p>
    {:else}
    {#each book.rows as row}
      <div class="line"><b>{row.symbol}</b><span>{quantityFor(row.symbol,row.quantity)} units</span>
        <span>Cost {dollars(row.costCents)}</span><span>Mark {price(row.mark)}</span><span>P&amp;L {price(row.pnl)}</span>
        <small>{row.obs?stamp(row.obs.at):"No current mark"}</small></div>
    {/each}
    <p>Gross mark less entry cost including fees. No hypothetical selling costs. Totals require every mark to be current.</p>
    {#if book.rows.length>1}
      <h2>Shared exposure</h2>
      {#each book.pairs as pair}
        <div class="line"><b>{pair.a} / {pair.b}</b><span>r {pair.r.toFixed(2)}</span><span>{pair.n} aligned returns</span></div>
      {:else}<p>Need at least 12 matching returns with variation in both instruments.</p>{/each}
    {/if}
    {/if}
  </section>
  <div class="split">
    <section>
      <header><h2>Stress terrain</h2><b>{price(impact)} impact</b></header>
      <p>Apply simultaneous price shocks to current holdings. Drag to rotate, hover to inspect.</p>
      <div class="inputs">
        <label>Crypto → {x}%<input type="range" min="-20" max="20" bind:value={crypto}/></label>
        <label>US stocks ↗ {y}%<input type="range" min="-20" max="20" bind:value={stocks}/></label>
      </div>
      {#if model}
        <div class="terrain"><MarketScene surface={model} index={index>=0?index:(stocks+20)*41+crypto+20} expanded inspect={i=>index=i}/></div>
      {:else}<p>3D terrain requires an open position and fresh prices for every holding.</p>{/if}
      <p>Simulated equity after shock <b>{price(book?.equity!=null&&impact!==null?book.equity+impact:null)}</b></p>
    </section>
    <section>
      <header><h2>Exit planner</h2>
        {#if choice}<select aria-label="Plan instrument" value={choice.symbol} onchange={e=>symbol=e.currentTarget.value}>
          {#each tape as row}<option>{row.symbol}</option>{/each}
        </select>{/if}
      </header>
      <div class="inputs">
        <label>Distance<select bind:value={basis}><option value="percent">Percent</option><option value="atr">ATR (14)</option></select></label>
        {#if basis==="percent"}<label>Distance %<input type="number" min="0.01" step="0.01" max="99" bind:value={gap}/></label>
        {:else}<label>ATR multiple<input type="number" min="0.1" step="0.1" max="20" bind:value={multiple}/></label>{/if}
        <label>Reward multiple<input type="number" min="0.1" step="0.1" max="20" bind:value={reward}/></label>
        <label>Loss budget · USD<input type="number" min="0.01" max="100000" bind:value={loss}/></label>
      </div>
      {#if basis==="atr"}<p>{atr?"Simple 14-bar average true range · "+usd(atr):"Waiting for 15 consecutive completed bars with price movement."}</p>{/if}
      {#if plan&&choice}
        <div class="line"><span>{choice.symbol} reference</span><b>{usd(choice.quote.price)}</b></div>
        <div class="line"><span>Stop level</span><b>{usd(plan.stop)}</b></div>
        <div class="line"><span>Target level</span><b>{usd(plan.target)}</b></div>
        {#if choice.points.length>=20}<div class="line"><span>Trail from higher of last 20 closes or mark</span><b>{usd(plan.trail)}</b></div>{/if}
        <div class="line"><span>Illustrative entry size</span><b>{usd(plan.budget)}</b></div>
      {:else}<p>Use a connected feed and valid positive inputs to model an exit.</p>{/if}
      <p>For planning only. Size divides the loss budget by the distance fraction, capped by paper cash and the per-entry limit. Excludes costs, gaps, quantity rounding and other limits. No stop is placed.</p>
    </section>
  </div>
</div>
<style>
  .risk{display:grid;gap:12px;padding-bottom:25px;font-size:13px}
  h1,h2,p{margin:0}h1{font-size:22px;letter-spacing:-.035em}h1 small{letter-spacing:normal;margin-left:10px}
  h2{font-size:15px;flex:1}small,p,label{color:var(--color-text-secondary);font:400 12px/1.55 var(--font-sans)}
  .split{display:grid;grid-template-columns:1.2fr 1fr;gap:12px}
  section{background:var(--color-surface-1);border:1px solid var(--color-border-default);border-radius:9px;padding:16px;display:grid;align-content:start;gap:13px;min-width:0}
  header,.line,.inputs{display:flex;align-items:center;gap:10px 20px;flex-wrap:wrap}
  .line{justify-content:space-between;border-top:1px solid var(--color-border-default);padding-top:10px}
  b{font:500 12px var(--font-mono);color:var(--color-brand-primary)}
  label{flex:1;min-width:98px}input,select{color:var(--color-text-primary);background:var(--color-surface-0);border:1px solid var(--color-border-default);padding:7px;border-radius:5px}
  input,label select{display:block;accent-color:var(--color-brand-primary);width:100%;margin:5px 0 0}
  .terrain{position:relative;height:248px}
  @media(max-width:880px){.split{grid-template-columns:1fr}.risk{grid-template-columns:minmax(0,1fr)}}
</style>
