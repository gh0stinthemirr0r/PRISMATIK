<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import { onMount, tick, untrack } from "svelte";
  import { instruments, maxAge, sources, stamp, usd, type Market } from "$lib/markets";
  import { feeds, issues } from "$lib/feed";
  import { tabNonce, coachRequest } from "$lib/localTab";
  import { paperErrors, dollars, paperNames, votesFor, type PaperAccount } from "$lib/paper";
  import { feedPlan, newsBinding } from "$lib/newsGate";
  import { references, webReports } from "$lib/references";
  import NewsCheck from "./NewsCheck.svelte";
  import type { PaperRule } from "$lib/paperSignal";
  import type { AssistantStatus } from "$lib/lessons";
  import { retainSelection, type Effort } from "$lib/modelChoice";
  import ModelSelector from "./ModelSelector.svelte";
  import { defaultLimits, validLimits, type ScanLimits } from "$lib/scanner";
  import type { ScanRequest, ScanResult } from "$lib/scanFeed";
  import { priceTrail, rankQueue, scanRows, type Candidate, type ScanRow } from "$lib/scanBoard";
  import AssetMark from "./AssetMark.svelte";
  import Assistant from "./Assistant.svelte";
  import PaperDesk from "./PaperDesk.svelte";

  let {interval,now,visible,samples,loading,paused=$bindable(false),retry,initial="",updateAccount}:{
    interval:number;now:number;visible:boolean;samples:Record<string,ScanResult>;
    loading:Partial<Record<Market,string>>;paused?:boolean;retry:()=>void;initial?:string;updateAccount:(account:PaperAccount)=>void;
  }=$props();
  const markets:Market[]=["crypto","stocks"];
  const setup=$derived("/workspace?market=stocks&asset=AAPL&interval="+interval+"&view=scanner&setup=alpaca");
  let selected=$state(untrack(()=>initial));
  let board=$state<HTMLElement>(),queuePanel=$state<HTMLElement>(),riskPanel=$state<HTMLElement>(),evidence=$state<HTMLElement>();
  let account=$state.raw<PaperAccount|null>(null);
  let failure=$state("");
  let note=$state("");
  let checking=$state(false);
  let uncertain=$state(false);
  let assistant=$state.raw<Assistant>();
  let ai=$state(false);
  let consent=$state("");
  function newsFor(row:Candidate){
    const plan=feedPlan(row.symbol,row.data.evidence[0].observedAt,now,$references,$webReports[row.symbol]);
    const votes=votesFor(row.signal);
    return {plan,votes,binding:newsBinding(row.symbol,plan,model,ai,votes,effort)};
  }
  let auth=$state.raw<AssistantStatus>({state:"off"});
  let model=$state(0);
  let effort=$state<Effort>("default");
  let rule=$state<PaperRule>("consensus");
  let budget=$state<number|undefined>(defaultLimits.budgetCents/100);
  let maxCost=$state<number|undefined>(defaultLimits.maxCostCents/100);
  let positions=$state<number|undefined>(defaultLimits.maxPositions);
  let minVotes=$state(defaultLimits.minVotes);
  let skipped=$state.raw<Record<string,string>>({});
  let active=$state.raw<{request:ScanRequest;candidate:Candidate;rule:PaperRule}|null>(null);
  const lifetime=new AbortController();
  const assets=$derived(instruments.filter(a=>$feeds[a.market]));
  const running=$derived(visible&&!paused);
  const linked=$derived(auth.state==="connected"&&!!auth.models?.[model]&&(auth.expires??0)>now);
  function cents(n:number|undefined){
    const v=(n??0)*100;
    return Math.abs(v-Math.round(v))<=1e-7?Math.round(v):0;
  }
  const limits=$derived<ScanLimits>({budgetCents:cents(budget),maxCostCents:cents(maxCost),maxPositions:positions??0,minVotes});
  const valid=$derived(validLimits(limits));
  const openCost=$derived(account?.positions.reduce((sum,p)=>sum+p.costCents,0)??0);
  const rows=$derived(scanRows(assets,running?samples:{},interval,now,account,rule,limits,skipped));
  const queue=$derived(rankQueue(rows));
  const observed=$derived(rows.filter(r=>r.data).length);
  const limited=$derived(rows.filter(r=>r.status==="limited").length);
  const focus=$derived(rows.find(r=>r.symbol===selected)??queue[0]??rows.find(r=>r.data)??rows[0]);
  const current=$derived(active&&rows.find(r=>r.symbol===active?.candidate.symbol));
  const reading=(n:number)=>n.toLocaleString("en-US",{maximumSignificantDigits:8});
  const label=(r:ScanRow)=>r.status==="pending"?"Waiting":r.status==="blocked"?"No signal":r.status==="skipped"?"Skipped":
    r.status==="limited"?"Limited":r.signal?.action==="buy"?"Buy":r.signal?.action==="sell"?"Sell":r.held?"Hold":"Flat";

  async function connection(){
    consent="";
    try{
      const next=await coachRequest("status",AbortSignal.any([lifetime.signal,AbortSignal.timeout(10000)]));
      if(!retainSelection(auth,next,model,effort)){model=0;effort="default";}
      auth=next;
    }
    catch{auth={state:"unavailable"};}
  }
  async function refresh(manual=false){
    if(checking||active||(!manual&&uncertain))return;
    checking=true;
    try{
      const res=await terminalFetch("/__paper/status",{method:"POST",cache:"no-store",credentials:"omit",
        headers:{"X-Prismatik-Tab":tabNonce()},signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(13000)])});
      if(!res.headers.get("content-type")?.includes("application/json"))throw new Error("unavailable");
      const body=await res.json();
      if(!res.ok||body.error)throw new Error(body.error??"unavailable");
      account=body;
      failure="";
      uncertain=false;
    }catch(e){
      const code=e instanceof Error?e.message:"";
      failure=Object.hasOwn(paperErrors,code)?paperErrors[code]:paperErrors.unavailable;
      account=null;
    }finally{checking=false;}
  }
  async function jump(target:HTMLElement|undefined){
    await tick();
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"nearest"});
  }
  function inspect(symbol:string){
    selected=symbol;
    void jump(evidence);
  }
  onMount(()=>{void connection();return ()=>lifetime.abort();});
  $effect(()=>{
    if(!visible)return;
    untrack(()=>void refresh());
    const timer=setInterval(()=>void refresh(),15000);
    return ()=>clearInterval(timer);
  });
  function skip(row:ScanRow){skipped={...skipped,[row.symbol]:row.status==="skipped"?"":row.key};}
  function reset(){
    budget=defaultLimits.budgetCents/100;maxCost=defaultLimits.maxCostCents/100;
    positions=defaultLimits.maxPositions;minVotes=defaultLimits.minVotes;
  }
  function review(candidate:Candidate){
    if(!account||active||checking||!valid||!running||!linked||!consent||newsFor(candidate).binding!==consent||now>=candidate.signal.expiresAt)return;
    selected=candidate.symbol;
    note="";
    active={candidate,rule,request:{
      account,limits,auth,model,effort,ai,consent,
      finish(message,result,failed){
        active=null;
        note=message;
        if(result){
          account=result;
          updateAccount(result);
          if(result.receipt?.status==="declined")skip(candidate);
        }
        if(failed){
          account=null;uncertain=true;
          failure=message;note="";
        }
      }
    }};
    consent="";
  }
</script>
<Assistant accountOnly bind:this={assistant} onClose={()=>void connection()}/>
{#if active}
  <PaperDesk asset={active.candidate.asset} data={current?.status==="eligible"?current.data??null:null}
    interval={active.candidate.data.interval} {now} rule={active.rule} ai={active.request.ai}
    scan={active.request} budget={active.request.limits.budgetCents/100}
    select={()=>{}} retry={()=>{}} setup="" feedMessage="" retryLabel=""/>
{/if}
<div class="scanner">
  <header class="intro">
    <div class="heading">
      <svg class="radar" class:sweeping={running&&assets.length>0} viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="20" r="18"/><circle cx="20" cy="20" r="11"/><circle cx="20" cy="20" r="4"/>
        <path d="M2 20h36M20 2v36"/><g><path d="M20 20V2a18 18 0 0 1 16 10Z" fill="currentColor" opacity=".25"/><path d="m20 20 16-8"/></g>
        <circle cx="26" cy="12" r="2" fill="currentColor"/>
      </svg>
      <div><h1>Opportunity scanner</h1><small>Supervised paper trading · {interval}m bars</small></div>
    </div>
    <div class="tools">
      <span class="pulse" class:ok={running&&observed>0}>{!running?"Paused":!assets.length?"Feeds off":observed+" / "+assets.length+" observed"}</span>
      <button class="jump" onclick={()=>jump(queuePanel)}>Queue {queue.length}</button>
      <button class="jump" onclick={()=>jump(riskPanel)}>Limits</button>
      <button disabled={!!active||!assets.length} onclick={()=>paused=!paused}>{paused?"Resume":"Pause"}</button>
      <button title="Refresh feeds and account" aria-label="Refresh feeds and account" disabled={checking||!!active}
        onclick={()=>{retry();void refresh(true);}}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 8a6.5 6.5 0 1 0 .3 4M16 3v5h-5"/></svg>
      </button>
    </div>
  </header>
  {#if failure}<div class="notice warn" role="alert">{failure} <button onclick={()=>void refresh(true)} disabled={checking}>Refresh account</button></div>{/if}
  {#if note}<div class="notice" role="status">{note} <button onclick={()=>note=""} aria-label="Dismiss message">×</button></div>{/if}
  <div class="layout">
    <section class="card board" bind:this={board} tabindex="-1" aria-label="Signal board">
      <div class="category">
        <h2>Signal board</h2>
        <label>Rule
          <select aria-label="Scanner strategy" bind:value={rule} disabled={!!active}>
            {#each Object.entries(paperNames) as [key,name]}<option value={key}>{name}</option>{/each}
          </select>
        </label>
      </div>
      {#each markets as market}
        {@const list=rows.filter(r=>r.asset.market===market)}
        {@const issue=list.map(r=>samples[r.symbol]).find(r=>typeof r==="string")}
        <div class="venue">
          <b>{market==="stocks"?"US stocks":"Crypto"}</b>
          <small>{sources[market]} · {list.length?list.filter(r=>r.data).length+"/"+list.length:"Off"}</small>
          {#if loading[market]}<small class="scanning">Checking {loading[market]}</small>{/if}
          {#if market==="stocks"&&(!list.length||issue)}<a href={setup}>Set up IEX ↗</a>{/if}
        </div>
        {#if list.length}
          {#if issue}<p class="problem">{issues[issue]}</p>{/if}
          <div class="matrix labels" aria-hidden="true">
            <span>Symbol</span><span>Last</span><span>Trend</span><span>Breakout</span><span>Reversion</span><span>Signal</span><span>Age</span>
          </div>
          {#each list as row (row.symbol)}
            {@const q=row.data?.quotes.find(item=>item.symbol===row.symbol)}
            {@const trail=row.data&&priceTrail(row.data)}
            <button class="matrix instrument" aria-pressed={focus?.symbol===row.symbol} onclick={()=>inspect(row.symbol)}
              title={row.reason} aria-label={"Inspect "+row.symbol+" · "+label(row)}>
              <div class="asset"><AssetMark symbol={row.symbol} size={25}/><div><b>{row.symbol}</b><small>{row.held?"Long":row.asset.name}</small></div></div>
              <div class="price">
                <b>{q&&(q.eventTime===undefined||(now>=q.eventTime&&now-q.eventTime<maxAge))?usd(q.price):"—"}</b>
                {#if trail}
                  <svg class:up={trail.rising} class:down={!trail.rising} viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
                    <polyline points={trail.points}/>
                  </svg>
                {/if}
              </div>
              {#each ["Trend","Breakout","Reversion"] as name,i}
                {@const state=row.signal?.rows[i]?.state}
                <span class="vote" class:long={state==="long"}><small>{name}</small>{state??"—"}</span>
              {/each}
              <b class="status" class:up={row.status==="eligible"&&row.signal?.action==="buy"}
                class:down={row.status==="eligible"&&row.signal?.action==="sell"} class:warn={row.status==="limited"}>{label(row)}</b>
              <small class="age">{row.data?Math.max(0,Math.floor((now-row.data.evidence[0].observedAt)/1000))+"s":"—"}</small>
            </button>
          {/each}
        {:else}
          <p class="off">Enable {sources[market]} to include {market==="crypto"?"five USD pairs":"four stocks and two ETFs"}.</p>
        {/if}
      {/each}
      <p class="legend">Age starts at ticker observation. Rules use the current paper position and 21 completed bars. US stocks can span scheduled closures and include extended hours. Missing intraday bars reset the count. Select a symbol for evidence.</p>
    </section>
    <aside>
      <section class="card queue" bind:this={queuePanel} tabindex="-1" aria-label="Rule candidates">
        <div class="category"><h2>Rule candidates <span class="count">{queue.length}</span></h2>
          <small>{limited} limited</small>
        </div>
        <div class="method">
          <div class="toggle" role="group" aria-label="Scanner review method">
            <button aria-pressed={!ai} disabled={!!active} onclick={()=>ai=false}>Defined rules</button>
            <button aria-pressed={ai} disabled={!!active} onclick={()=>{ai=true;void connection();}}>✧ OpenAI</button>
          </div>
            <div class="tools">
              {#if linked}
                <ModelSelector status={auth} task="paper" bind:model bind:effort disabled={!!active}
                  onchange={()=>{consent="";note="";}}/>
              {/if}
              <button onclick={()=>assistant?.open()} disabled={!!active}>{linked?"Manage":"Connect ChatGPT"}</button>
            </div>
            <p>Every candidate needs an OpenAI news scan before review. {ai?"The model also reviews anonymous rule votes.":"Rules set the direction."} Each scan uses your plan.</p>
        </div>
        {#if !queue.length}
          <div class="quiet">
            <b>{!account?"Account required":!running?"Scanner paused":!assets.length?"No feeds enabled":observed?"No eligible changes":"Checking market data"}</b>
            <p>{!running?"Resume to collect fresh observations.":limited?"Select a limited signal to see the blocking condition.":"Only fresh signals that change a position and meet your limits enter the queue."}</p>
          </div>
        {/if}
        <div class="candidates">
        {#each queue as row,i (row.symbol)}
          {@const check=newsFor(row)}
          <div class="idea">
            <div class="line">
              <small>#{i+1}</small>
              <button class="text" onclick={()=>inspect(row.symbol)}>
                <b class:up={row.signal.action==="buy"} class:down={row.signal.action==="sell"}>{label(row)} {row.symbol}</b>
                <small>{row.votes}/3 agree · {row.held?"Full exit":dollars(limits.budgetCents)}</small>
              </button>
              <button class="review" disabled={!!active||checking||!linked||!check.binding||check.binding!==consent}
                aria-label={"Scan news for "+row.signal.action+" "+row.symbol}
                onclick={()=>review(row)}>{active?.candidate.symbol===row.symbol?"Preparing…":"Scan news"}</button>
            </div>
            <div class="line"><small>Refresh required in {Math.ceil((row.signal.expiresAt-now)/1000)}s</small>
              <button class="skip" disabled={!!active} onclick={()=>skip(row)}>Skip this bar</button>
            </div>
            <NewsCheck {...check} symbol={row.symbol} {ai} bind:consent disabled={!!active||!linked}/>
          </div>
        {/each}
        </div>
        <p class="legend">Exits first, then vote count, then symbol. Each ticket requires approval. No broker orders.</p>
      </section>
      <section class="card limits" bind:this={riskPanel} tabindex="-1" aria-label="Scanner limits">
        <div class="category"><h2>Scanner limits</h2><button class="skip" disabled={!!active} onclick={reset}>Reset defaults</button></div>
        <fieldset disabled={!!active}>
          <label>Entry budget · USD<input type="number" min="0.01" step="0.01" max="10000" bind:value={budget}/></label>
          <label>Max open cost · USD<input type="number" min="0.01" step="0.01" max="100000" bind:value={maxCost}/></label>
          <label>Max positions<input type="number" min="1" max={instruments.length} step="1" bind:value={positions}/></label>
          <label>Minimum votes<select bind:value={minVotes} aria-describedby="vote-policy">
            <option value={1}>1 of 3 · Single</option>
            <option value={2}>2 of 3 · Pair</option>
          </select></label>
        </fieldset>
        {#if !valid}<p class="problem">Enter a budget up to $10,000 and open cost up to $100,000 with at most two decimals. Choose 1–11 positions.</p>{/if}
        {#if account}
          <div class="balance">
            <div class="line"><small>Open cost · {account.positions.length} positions</small><b>{dollars(openCost)}</b></div>
            <progress aria-label="Open cost against scanner limit" value={Math.min(openCost,limits.maxCostCents)} max={limits.maxCostCents||1}></progress>
            <div class="line"><small>Available paper cash</small><b>{dollars(account.cashCents)}</b></div>
          </div>
        {/if}
        <p class="legend" id="vote-policy">A buy pair needs trend with either breakout or mean reversion. All three cannot enter or exit together. Consensus always needs two votes. The minimum applies to exits too. Entry caps include fees and the full budget.</p>
      </section>
    </aside>
    {#if focus}
      <section class="card evidence" bind:this={evidence} tabindex="-1" aria-label="Selected signal">
        <div class="category">
          <h2>{focus.symbol} · {label(focus)}</h2>
          <button class="skip" onclick={()=>jump(board)}>Back to board ↑</button>
          {#if focus.status==="skipped"}<button class="skip" onclick={()=>skip(focus)}>Restore to scan</button>{/if}
          <a href={"/workspace?market="+focus.asset.market+"&asset="+focus.symbol+"&interval="+interval}>View market ↗</a>
        </div>
        <p class:warn={focus.status==="limited"}>{focus.reason}</p>
        {#if focus.status==="eligible"}
          <p><button class="skip" onclick={()=>jump(queuePanel)}>View approval queue →</button></p>
        {/if}
        {#if focus.signal}
          <div class="metrics">
            {#each focus.signal.rows as row}
              <div><b>{row.name}</b><small>{row.metric} {reading(row.value)}</small><small>{row.reference} {reading(row.threshold??0)}</small></div>
            {/each}
          </div>
        {/if}
        {#if focus.data}
          <details>
            <summary>Source records · {sources[focus.asset.market]}</summary>
            {#if focus.signal}<p>Last completed bar ended {stamp(focus.signal.closeAt)}.</p>{/if}
            <p>{focus.asset.market==="crypto"?"Kraken reports ticker observation time only.":"IEX covers one exchange. A fresh observation can contain an older trade."}</p>
            {#each focus.data.evidence as record}<pre>{stamp(record.observedAt)}{"\n"}{record.path}{"\n"}{record.hash}</pre>{/each}
          </details>
        {/if}
      </section>
    {/if}
  </div>
</div>
<style>
  .scanner{display:grid;grid-template-columns:minmax(0,1fr);--edge:1px solid var(--color-border-default);gap:10px;padding-bottom:15px;font:13px var(--font-sans);}
  .card,.notice{background:var(--color-surface-1);border:var(--edge);border-radius:9px;min-width:0;overflow:hidden;}
  .card{scroll-margin-block:66px;}
  .candidates{max-height:clamp(200px,31dvh,420px);overflow-y:auto;}
  .jump{display:none;}
  .layout{display:grid;grid-template-columns:minmax(0,1fr) clamp(320px,28vw,440px);grid-template-rows:max-content 1fr;gap:10px;align-items:start;}
  .board{grid-column:1;}
  aside{grid-row:1/span 2;grid-column:2;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;}
  .evidence{grid-column:1;}
  .intro,.heading,.tools,.category,.line,.asset,.toggle,.venue,.notice{display:flex;align-items:center;gap:9px;}
  .intro,.category,.line,.notice{justify-content:space-between;}
  .intro,.category,.tools{flex-wrap:wrap;}
  .intro{padding:7px 2px 10px;}
  .heading{gap:13px;}
  h1,h2,p{margin:0;}
  h1,h2{font-weight:600;letter-spacing:-.03em;}
  h1{font-size:clamp(20px,1.85vw,29px);margin-bottom:3px;}
  h2{font-size:16px;}
  p{color:var(--color-text-secondary);font:12px/1.55 var(--font-sans);}
  small{font:11px/1.4 var(--font-mono);color:var(--color-text-tertiary);}
  svg{display:block;width:16px;height:16px;stroke:currentColor;stroke-width:1.65;stroke-linecap:round;stroke-linejoin:round;fill:none;}
  .radar{width:42px;height:42px;color:var(--color-chart-secondary);stroke-width:1;filter:drop-shadow(0 0 8px color-mix(in srgb,currentColor 28%,transparent));}
  .radar>circle,.radar>path{opacity:.55;}
  @media(prefers-reduced-motion:no-preference){.sweeping g{transform-origin:center;animation:sweep 5s linear infinite;}}
  @keyframes sweep{to{transform:rotate(360deg);}}
  .pulse{color:var(--color-text-tertiary);font:11px var(--font-mono);margin-right:5px;}
  .pulse::before{display:inline-block;content:"";width:6px;height:6px;margin-right:8px;border-radius:50%;background:currentColor;box-shadow:0 0 0 4px color-mix(in srgb,currentColor 12%,transparent);}
  .ok,.up{color:var(--color-up);}
  .down{color:var(--color-down);}
  .warn,.problem{color:var(--color-warning);}
  .problem,.off,.legend{padding:11px 15px;}
  .legend{border-top:var(--edge);color:var(--color-text-tertiary);}
  .problem{background:color-mix(in srgb,currentColor 5%,transparent);}
  .notice{padding:10px 15px;line-height:1.5;}
  input,select,button{border-radius:6px;border:var(--edge);background:var(--color-surface-solid);color:var(--color-text-primary);font:500 12px var(--font-sans);padding:7px 10px;min-width:0;}
  select,button,summary{cursor:pointer;}
  button:disabled{opacity:.6;cursor:default;}
  button:hover:not(:disabled),select:hover,input:hover{border-color:var(--color-brand-primary);}
  a,summary{color:var(--color-brand-primary);font:500 12px var(--font-sans);text-decoration:none;}
  a:hover{text-decoration:underline;}
  .category,.venue{padding:13px 16px;}
  .category label{display:flex;align-items:center;gap:9px;}
  .venue{background:var(--color-surface-2);border-block:var(--edge);padding-block:9px;}
  .venue a,.scanning{margin-left:auto;}
  .scanning,.count{color:var(--color-chart-secondary);}
  .matrix{display:grid;grid-template-columns:minmax(110px,1.42fr) minmax(82px,1.2fr) repeat(3,minmax(55px,1fr)) minmax(70px,.9fr) 40px;text-align:center;align-items:center;gap:6px;padding:9px 15px;}
  .matrix>:first-child{text-align:left;}
  .matrix>:last-child{text-align:right;}
  .labels{font:10px var(--font-mono);letter-spacing:.04em;color:var(--color-text-tertiary);text-transform:uppercase;}
  .instrument{width:100%;background:none;border:none;border-radius:0;border-top:var(--edge);min-height:64px;}
  .instrument[aria-pressed=true],.instrument:hover{background:var(--color-brand-primary-soft);box-shadow:inset 3px 0 var(--color-brand-primary);}
  .instrument:hover:not(:disabled){border-color:var(--color-border-default);}
  .asset{min-width:0;}
  .asset div{min-width:0;}
  .asset b{font-size:14px;letter-spacing:.01em;}
  .asset small,.text small{display:block;margin-top:2px;font:11px var(--font-sans);overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
  .price{display:grid;justify-items:center;gap:3px;}
  .price b,.balance b{font:500 12px var(--font-mono);}
  .price svg{width:min(88px,100%);height:22px;stroke-width:1.9;}
  .vote{font:500 11px var(--font-mono);text-transform:uppercase;color:var(--color-text-tertiary);}
  .vote::before{content:"";display:inline-block;width:5px;height:5px;background:currentColor;border-radius:50%;margin:0 5px 2px 0;}
  .vote.long{color:var(--color-chart-secondary);}
  .vote small{display:none;}
  .status{display:block;justify-self:center;font:550 11px var(--font-sans);border-radius:4px;padding:5px 8px;white-space:nowrap;background:color-mix(in srgb,currentColor 8%,transparent);}
  .count{display:inline-block;min-width:20px;text-align:center;padding:3px 5px;margin-left:5px;font:500 12px var(--font-mono);background:var(--color-surface-3);border-radius:5px;}
  .queue{background:linear-gradient(120deg,var(--color-brand-primary-soft),transparent 52%),var(--color-surface-1);}
  .method,.balance,.idea,.quiet{padding:0 15px 13px;display:grid;gap:9px;grid-template-columns:minmax(0,1fr);}
  .toggle{background:var(--color-surface-solid);border:var(--edge);border-radius:6px;padding:3px;gap:3px;}
  .toggle button{border:none;flex:1;}
  .toggle [aria-pressed=true]{background:var(--color-brand-primary-soft);color:var(--color-brand-primary);}
  .quiet,.idea{border-top:var(--edge);padding-top:14px;gap:6px;}
  .idea .text,.skip{padding:2px 0;border:0;background:none;}
  .idea .text{text-align:left;margin-right:auto;font-size:14px;}
  .skip{color:var(--color-brand-primary);font-size:12px;}
  .skip:hover,.text:hover{text-decoration:underline;}
  .review{background:var(--color-brand-primary);color:var(--color-surface-0);font-weight:600;padding-inline:15px;}
  .review:hover{filter:brightness(1.08);}
  fieldset,.metrics{border:none;padding:0 16px 16px;margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px;min-width:0;}
  label,.metrics div{display:grid;gap:5px;font:500 12px var(--font-sans);color:var(--color-text-secondary);min-width:0;}
  label input{font-family:var(--font-mono);}
  progress{height:5px;width:100%;accent-color:var(--color-chart-secondary);}
  .evidence p,.evidence details{padding:0 16px 13px;}
  .evidence details p{padding:10px 0 0;}
  .metrics{grid-template-columns:repeat(3,minmax(0,1fr));}
  .metrics div{padding:10px;border:var(--edge);border-radius:6px;}
  pre{overflow-wrap:anywhere;white-space:pre-wrap;font:11px/1.6 var(--font-mono);color:var(--color-text-secondary);}
  @media(max-width:1100px){.matrix{padding-inline:9px;gap:3px;grid-template-columns:104px 84px repeat(3,1fr) 65px 31px;}.labels,.vote{font-size:10px;}}
  @media(max-width:998px){.layout{display:flex;flex-direction:column;align-items:stretch;}aside{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;}.evidence{order:2;}.jump{display:inline-block;}}
  @media(max-width:720px){
    aside{grid-template-columns:minmax(0,1fr);}
    .category,.venue{padding:11px;}
    .labels{display:none;}
    .instrument{grid-template-columns:1.18fr 1fr .78fr .44fr;gap:8px 3px;padding:10px;min-height:86px;}
    .vote{grid-row:2;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:3px;}
    .vote small{display:block;text-transform:none;font-size:10px;}
    .vote::before{display:none;}
    .price b{font-size:11px;}
    .instrument .status{grid-area:1/3;}
    .age{grid-area:1/4;}
    .intro .tools{width:100%;gap:5px;}
    .intro .tools button{padding:6px 8px;font-size:11px;}
    .pulse{margin:0 auto 0 4px;font-size:10px;}
    .metrics{grid-template-columns:1fr;gap:5px;padding-inline:10px;}
    .metrics div{grid-template-columns:1fr 1fr;align-items:center;}
    .metrics b{grid-row:span 2;}
    .metrics small{font-size:10px;}
    .asset{gap:5px;}
    .category label{font-size:0;gap:0;}
    .heading{gap:9px;}
    .radar{width:34px;height:34px;}
  }
</style>
