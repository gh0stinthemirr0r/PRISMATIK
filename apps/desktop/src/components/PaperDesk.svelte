<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import {onMount,onDestroy,tick} from "svelte";
  import {tabNonce,coachRequest} from "$lib/localTab";
  import {instruments,stamp,usd,utc,type Asset,type Snapshot} from "$lib/markets";
  import {evaluatePaper,type PaperRule} from "$lib/paperSignal";
  import {paperNames,paperErrors,quantityFor,dollars,fillPrice,votesFor,
    type PaperAccount,type PaperProjection,type Proposal,type Review} from "$lib/paper";
  import { references, syncNews, webReports } from "$lib/references";
  import { feedPlan, newsBinding } from "$lib/newsGate";
  import NewsCheck from "./NewsCheck.svelte";
  import {paperReasons} from "$lib/paperAI";
  import type {AssistantStatus} from "$lib/lessons";
  import {effortHeaders, effortNames, retainSelection, type Effort} from "$lib/modelChoice";
  import ModelSelector from "./ModelSelector.svelte";
  import type {ScanRequest} from "$lib/scanFeed";
  import Assistant from "./Assistant.svelte";
  import MultiScaleChart from "./MultiScaleChart.svelte";
  import PaperLedger from "./PaperLedger.svelte";
  import MarketScene from "./MarketScene.svelte";

  let {asset,data,interval,now,select,feedMessage,setup,retry,retryLabel,scan,
    rule=$bindable<PaperRule>("trend"),ai=$bindable(false),budget=$bindable<number|undefined>()}:{
    asset:Asset;data:Snapshot|null;interval:number;now:number;select:(symbol:string)=>void;
    feedMessage:string;setup:string;retry:()=>void;retryLabel:string;
    rule?:PaperRule;ai?:boolean;budget?:number;scan?:ScanRequest;
  }=$props();
  let account=$state.raw<PaperAccount|null>(null);
  let assistant=$state.raw<Assistant>();
  let auth=$state.raw<AssistantStatus>({state:"off"});
  let model=$state(0);
  let effort=$state<Effort>("default");
  let review=$state.raw<Review|null>(null);
  let summary=$state("");
  let failure=$state("");
  let warning=$state("");
  let busy=$state("");
  let confirm=$state<HTMLDialogElement>();
  let receipt=$state("");
  let candles=$state(true);
  let invalidated=$state(false);
  const lifetime=new AbortController();
  const position=$derived(account?.positions.find(p=>p.symbol===asset.symbol));
  const signal=$derived(data && account?evaluatePaper(data,now,position?"long":"flat",ai?"consensus":rule):null);
  const quote=$derived(data?.quotes.find(q=>q.symbol===asset.symbol));
  const votes=$derived(signal?.status==="ready"?votesFor(signal):null);
  const amount=$derived(position?0:Math.round((budget??0)*100));
  const invalidBudget=$derived(!position && (!budget || budget<.01 || budget>10000 ||
    Math.abs(budget*100-amount)>1e-7 || amount>(account?.cashCents??0)));
  const linked=$derived(auth.state==="connected"&&!!auth.models?.[model]&&(auth.expires??0)>now);
  const plan=$derived(feedPlan(asset.symbol,data?.evidence[0]?.observedAt??now,now,$references,$webReports[asset.symbol]));
  const binding=$derived(newsBinding(asset.symbol,plan,model,ai,votes,effort));
  let consent=$state("");
  let reviewedWire=$state("");
  const pending=$derived(busy==="approve"||busy==="decline");
  const remaining=$derived(review?Math.max(0,Math.ceil((Math.min(review.preview.expiresAt,review.preview.news?.validUntil??0)-now)/1000)):0);
  const changed=$derived.by(()=>{
    if(!review)return false;
    if(!data || !quote || !account || !remaining || !linked || !plan.wire || plan.wire!==reviewedWire)return true;
    const check=evaluatePaper(data,now,position?"long":"flat",review.preview.rule);
    return check.status!=="ready" || check.action!==review.preview.side || check.closeAt!==review.signal.closeAt ||
      JSON.stringify(check.rows)!==JSON.stringify(review.signal.rows) ||
      Math.abs(check.priceMicros-review.signal.priceMicros)>review.signal.priceMicros*.005;
  });
  $effect(()=>{if(review && changed)invalidated=true;});
  const disable=$derived(!!busy || !!review || !!failure || signal?.status!=="ready" ||
    !linked || !binding || consent!==binding || (!ai&&signal.action==="wait") || invalidBudget);
  const actionLabel=$derived(!linked?"Connect ChatGPT to scan":plan.blocked?"News scan required":!ai&&signal?.action==="wait"?"No change needed":"Scan news & review");
  const context=$derived(data?.asset+"-"+signal?.closeAt+"-"+position?.quantity+"-"+JSON.stringify(votes));
  let noteContext=$state("");
  const showSummary=$derived(summary && context===noteContext);
  function clearNotice(){summary=warning=receipt="";}
  function tabHeaders():Record<string,string>{
    return {"X-Prismatik-Tab":tabNonce(),...(scan?{"X-Prismatik-Scan":asset.symbol}:{})};
  }
  function message(err:unknown){
    const key=err instanceof Error?err.message:"";
    return Object.hasOwn(paperErrors,key)?paperErrors[key]:paperErrors.unavailable;
  }
  async function api<T>(path:string,headers:Record<string,string>={}):Promise<T>{
    const changing=path==="approve"||path==="decline";
    const response=await terminalFetch("/__paper/"+path,{
      method:"POST",headers:{...tabHeaders(),...headers},cache:"no-store",credentials:"omit",
      signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(path.startsWith("preview")?55000:13000)])
    }).catch(()=>{throw new Error(changing?"unknown":"unavailable");});
    if(!response.headers.get("content-type")?.includes("application/json"))throw new Error(changing?"unknown":"unavailable");
    const body=await response.json().catch(()=>{throw new Error(changing?"unknown":"unavailable");});
    if(!response.ok||body.error)throw new Error(body.error??"unavailable");
    return body;
  }
  async function refresh(){
    if(busy||review)return;
    busy="refresh";
    try{account=await api<PaperAccount>("status");failure="";}
    catch(e){account=null;failure=message(e);}
    finally{busy="";}
  }
  async function connection(){
    consent="";
    try{
      const next=await coachRequest("status");
      if(!retainSelection(auth,next,model,effort)){model=0;effort="default";}
      auth=next;
    }
    catch{auth={state:"unavailable"};}
  }
  onMount(()=>{
    // A scanner instance exists only for a single explicit Review click.
    // Polling alone never mounts a reviewer or sends a model request.
    if(scan){
      account=scan.account;
      auth=scan.auth;
      consent=scan.consent;
      model=scan.model;
      effort=scan.effort;
      void preview().then(()=>{
        if(!lifetime.signal.aborted&&!review)scan?.finish(warning||summary||paperErrors.changed,undefined,!!failure);
      });
      return;
    }
    void refresh();
    void connection();
    const onVisibility=()=>{if(!document.hidden && !review){void refresh();void connection();}};
    document.addEventListener("visibilitychange",onVisibility);
    return ()=>document.removeEventListener("visibilitychange",onVisibility);
  });
  function discard(token:string){
    void terminalFetch("/__paper/discard",{method:"POST",headers:{...tabHeaders(),"X-Prismatik-Review":token},
      credentials:"omit",cache:"no-store",keepalive:true}).catch(()=>{});
  }
  onDestroy(()=>{lifetime.abort();if(review&&!pending)discard(review.token);});
  function cancel(){
    if(pending)return;
    if(review)discard(review.token);
    review=null;confirm?.close();
    scan?.finish("");
  }
  async function preview(){
    if(disable||!data||!account||!votes)return;
    clearNotice();
    const initial=context;
    busy="preview";
    const method=ai?"ai-"+model:rule;
    const wire=plan.wire;
    const requestBinding=binding;
    consent="";
    const headers:Record<string,string>={...effortHeaders(effort),"X-Prismatik-Book":account.root,"X-Prismatik-Model":String(model),
      "X-Prismatik-Share":"reviewed-labels-v1","X-Prismatik-News":wire};
    if(scan){
      const {budgetCents,maxCostCents,maxPositions,minVotes}=scan.limits;
      headers["X-Prismatik-Limits"]=[budgetCents,maxCostCents,maxPositions,minVotes].join(",");
    }
    if(ai)headers["X-Prismatik-Votes"]=[votes.trend,votes.breakout,votes.reversion].join(",");
    try{
      await syncNews();
      if(requestBinding!==binding||!linked||lifetime.signal.aborted)throw Error("newsChanged");
      const result=await api<Proposal>(["preview",asset.symbol,interval,data.retrievedAt,amount,method].join("/"),headers);
      if(lifetime.signal.aborted||context!==initial||requestBinding!==binding){
        if(result.review)discard(result.review.token);
        throw new Error("changed");
      }
      if(result.review){
        reviewedWire=wire;
        invalidated=false;
        review=result.review;
        await tick();
        confirm?.showModal();
      }else{
        noteContext=initial;
        summary=(result.decision?result.decision.model+" · "+paperReasons[result.decision.rationale]+" ":"")+result.reason;
      }
    }catch(e){
      warning=message(e);
      if(e instanceof Error && e.message==="conflict")failure=warning;
      if(e instanceof Error && e.message==="expired")void connection();
    }finally{busy="";}
  }
  async function resolveTicket(action:"approve"|"decline"){
    if(!review||busy||!remaining||((invalidated||changed)&&action==="approve"))return;
    busy=action;
    const {token}=review;
    try{
      const result=await api<PaperProjection>(action,{"X-Prismatik-Review":token,"X-Prismatik-News":plan.wire});
      const r=result.receipt;
      if(!r||r.id!==review.preview.id)throw new Error("unknown");
      account=result;
      if(r.status==="filled"){
        receipt="Paper "+r.side+" filled · "+quantityFor(r.symbol,r.quantity)+" "+r.symbol+" at "+fillPrice(r.priceMicros)+
          " · "+dollars(r.feeCents)+" fee";
      }else if(r.status==="declined")receipt="Declined · Paper balance unchanged.";
      else warning=r.reason;
      scan?.finish(receipt||warning,result);
    }catch(e){
      // Never retry a decision. Force reconciliation before another proposal.
      failure=message(e);account=null;
      scan?.finish(failure,undefined,true);
    }finally{review=null;busy="";confirm?.close();}
  }
  const metric=(n:number)=>n.toLocaleString("en-US",{maximumSignificantDigits:8});
</script>

{#if !scan}
<Assistant accountOnly bind:this={assistant} onClose={()=>void connection()}/>
<div class="paper">
  <header class="book box">
    <div class="identity">
      <b><i></i>Paper account</b>
      <small>Simulation only · USD</small>
    </div>
    {#if account}
      <div><small>Available cash</small><strong>{dollars(account.cashCents)}</strong></div>
      <div><small>Open cost basis</small><strong>{dollars(account.positions.reduce((total,p)=>total+p.costCents,0))}</strong></div>
      <div><small>Realized P&amp;L</small><strong class:up={account.realizedCents>0} class:down={account.realizedCents<0}>{dollars(account.realizedCents)}</strong></div>
      <div><small>Total fees</small><strong>{dollars(account.feesCents)}</strong></div>
    {:else}
      <p>{failure||"Verifying local account…"}</p>
    {/if}
    <button class="reload" disabled={!!busy||!!review} onclick={refresh} title="Refresh paper account" aria-label="Refresh paper account">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 8a6.5 6.5 0 1 0 .3 4M16 3v5h-5"/></svg>
    </button>
  </header>
  {#if failure && account}<div role="alert" class="alert">{failure}</div>{/if}
  {#if receipt}<div role="status" class="notice">{receipt}</div>{/if}
  <div class="desk">
    <section class="chart box">
      <header class="pair">
        <select aria-label="Paper instrument" value={asset.symbol} onchange={e=>select(e.currentTarget.value)}>
          {#each instruments.filter(a=>a.market===asset.market) as a}
            <option value={a.symbol}>{a.symbol}{a.market==="crypto"?"/USD":""}</option>
          {/each}
        </select>
        {#if quote}<strong>{usd(quote.price)}</strong>{/if}
        <span>{asset.name}</span>
        {#if data}<button class="style" onclick={()=>candles=!candles}>{candles?"Line chart":"Candles"}</button>{/if}
      </header>
      {#if data}
        <div class="plot">
          <MultiScaleChart data={data.bars} {interval} {candles} averages={false} symbol={asset.symbol} external={null} inspect={()=>{}}/>
        </div>
      {:else}
        <div class="empty">
          {#if retryLabel}<div class="illustration" aria-hidden="true"><MarketScene/></div>{/if}
          <h2>{asset.market==="stocks"?"Alpaca IEX":"Kraken"}</h2><p>{feedMessage}</p>
          <div class="row">
            {#if asset.market==="stocks"}<a href={setup}>Set up Alpaca IEX →</a>{/if}
            {#if retryLabel}<button class="accent" onclick={retry}>{retryLabel}</button>{/if}
          </div>
        </div>
      {/if}
      {#if signal?.status==="ready"}
        <div class="voteHead"><b>Rule votes</b><small>Bar ended {utc(signal.closeAt)} UTC</small></div>
        <div class="voting">
          {#each signal.rows as row}
            <button disabled={!!busy||ai} aria-pressed={!ai && rule===row.id} onclick={()=>{if(row.id!=="hold"){rule=row.id;clearNotice();}}}>
              <span>{row.name}</span><b class:up={row.state==="long"}>{row.state}</b>
              <small title={row.metric+" "+row.comparison+" "+row.reference}>{row.metric} {metric(row.value)}</small>
              <small>{row.reference} {metric(row.threshold??0)}</small>
            </button>
          {/each}
        </div>
      {:else if data}<p class="alert">{signal?.reason??"Waiting for the verified account."}</p>{/if}
    </section>

    <section class="composer box">
      <header class="row"><h2>Trade proposal</h2><small>{position?"Long · "+quantityFor(asset.symbol,position.quantity):account?"Flat":"—"}</small></header>
      <div class="switch" role="group" aria-label="Recommendation method">
        <button disabled={!!busy} aria-pressed={!ai} onclick={()=>{ai=false;clearNotice();}}>Defined rules</button>
        <button disabled={!!busy} aria-pressed={ai} onclick={()=>{ai=true;clearNotice();void connection();}}>✧ OpenAI</button>
      </div>
      <div class="row"><b>{linked?"ChatGPT plan":"ChatGPT access"}</b>
        <button class="accent" disabled={!!busy} onclick={()=>assistant?.open()}>{linked?"Manage":"Connect ChatGPT"}</button>
      </div>
      {#if linked}
        <ModelSelector status={auth} bind:model bind:effort task="paper" disabled={!!busy||!!review}
          onchange={()=>{consent=""; clearNotice();}}/>
      {/if}
      <p>{ai?"OpenAI checks news and can select a rule or abstain.":"Rules set the direction. OpenAI must review the news before either an entry or an exit."} Each scan uses your plan.</p>
      <NewsCheck {plan} symbol={asset.symbol} {ai} {votes} {binding} bind:consent disabled={!!busy||!linked}/>
      {#if !ai}
        <label>Strategy
          <select disabled={!!busy} bind:value={rule} onchange={clearNotice}>
            {#each Object.entries(paperNames) as [id,name]}<option value={id}>{name}</option>{/each}
          </select>
        </label>
        <div class="insight">
          <strong class:up={signal?.action==="buy"} class:down={signal?.action==="sell"}>
            {!signal || signal.status==="blocked"?"Waiting for evidence":signal.action==="buy"?"Entry candidate":signal.action==="sell"?"Exit candidate":position?"Hold position":"Stay flat"}
          </strong>
          <p>{signal?.reason??"Fresh market data and a verified paper account are required."}</p>
        </div>
      {/if}
      {#if position}
        <div class="row"><b>Exit size</b><span>All {quantityFor(asset.symbol,position.quantity)} {asset.symbol}</span></div>
      {:else}
        <label>Entry budget · USD
          <input type="number" min="0.01" max="10000" step="0.01" disabled={!!busy} bind:value={budget} oninput={clearNotice}/>
        </label>
        {#if invalidBudget}<p class="alert">Enter up to $10,000 within your paper cash balance. Use at most two decimals.</p>{/if}
      {/if}
      <p class="terms">Long only · $10,000 entry cap · 5 bps fee and 5 bps slippage per side. {asset.market==="stocks"?"Whole shares.":"Up to 8 decimal places."}</p>
      {#if showSummary}<p role="status" class="notice">{summary}</p>{/if}
      {#if warning && !failure}<p class="alert" role="alert">{warning}</p>{/if}
      <button class="primary" disabled={disable} onclick={preview}>{busy==="preview"?"Checking news with OpenAI…":actionLabel}</button>
      <small class="policy">Approval required · No broker connection</small>
    </section>
  </div>
  {#if account}
    <div class="box"><PaperLedger {account} {select} {data} {now}/></div>
  {/if}
</div>

{/if}
<dialog bind:this={confirm} aria-labelledby="ticket-heading" oncancel={e=>{e.preventDefault();cancel();}}>
  {#if review}
    {@const r=review.preview}
    {@const buy=r.side==="buy"}
    {@const total=r.amountCents+(buy?r.feeCents:-r.feeCents)}
    <header class="row"><small>SIMULATION ONLY</small><button aria-label="Close paper review" disabled={pending} onclick={cancel}>×</button></header>
    <h2 id="ticket-heading">Review paper {r.side} · {r.symbol}</h2>
    <p>{review.decision?review.decision.model+" · "+paperReasons[review.decision.rationale]:"Defined rules ·"} {review.signal.reason}</p>
    {#if r.scan}
      <p class="notice">Scanner · {r.scan.votes}/3 votes · Minimum {r.scan.minVotes}
        {#if buy} · {dollars(r.scan.budgetCents)} entry · {r.scan.maxPositions} positions · {dollars(r.scan.maxCostCents)} open cost cap
        {:else} · Full exit{/if}</p>
    {/if}
    <div class="why">
      {#each review.signal.rows.filter(row=>r.rule==="consensus"||row.id===r.rule) as row}
        <span><b>{row.name} · {row.state}</b> &nbsp; {row.metric} {metric(row.value)} · {row.reference} {metric(row.threshold??0)}</span>
      {/each}
    </div>
    <dl>
      <dt>Quantity</dt><dd>{quantityFor(r.symbol,r.quantity)} {r.symbol}</dd>
      <dt>Reference price</dt><dd>{fillPrice(review.signal.priceMicros)}</dd>
      <dt>Simulated fill · 5 bps slippage</dt><dd>{fillPrice(r.priceMicros)}</dd>
      <dt>Fee · 5 bps</dt><dd>{dollars(r.feeCents)}</dd>
      <dt>{buy?"Cash debited":"Cash credited"}</dt><dd>{dollars(total)}</dd>
      <dt>Cash after approval</dt><dd>{dollars((account?.cashCents??0)+(buy?-total:total))}</dd>
      {#if account}
        {@const cost=account.positions.reduce((sum,p)=>sum+p.costCents,0)}
        {@const after=cost+(buy?total:-(position?.costCents??0))}
        <dt>Open cost after approval</dt><dd>{dollars(after)}{account.risk?" / "+dollars(account.risk.limits.maxCostCents):""}</dd>
        <dt>Open positions</dt><dd>{account.positions.length} → {account.positions.length+(buy?1:-1)}</dd>
        {#if buy}<dt>5% fall from fill · before exit costs</dt><dd class="down">{dollars(-Math.round(r.amountCents*.05)-r.feeCents)}</dd>{/if}
      {/if}
    </dl>
    <small>{data?.provider??"Feed paused"} · {r.interval}m · Observed {stamp(r.observedAt)}</small>
    <p>The simulated fill is fixed for this review. A signal change or a price move over 0.5% cancels approval. No money or orders leave this device.</p>
    {#if r.news}
      <div class="notice">OpenAI news scan passed · {r.news.model} · {effortNames[effort]} · {r.news.rationale==="routine_coverage"?"Routine coverage":"Mixed activity"}</div>
      <details>
        <summary>Reviewed feeds · {r.news.sources.length} · {stamp(r.news.reviewedAt)}</summary>
        {#each r.news.sources as row}
          <p>{row.id} · {stamp(row.observedAt)}</p><pre>{row.hash}</pre>
        {/each}
        <pre>Evidence {r.news.evidenceHash}{"\n"}Prompt {r.news.promptHash}{"\n"}Response {r.news.responseHash}</pre>
      </details>
    {/if}
    <details><summary>Evidence and account</summary>
      <pre>Bar end   {stamp(r.barEnd)}{"\n"}Ticker    {r.tickerHash}{"\n"}Bars      {r.barsHash}{"\n"}Account   {account?.root}{"\n"}Decision  {r.evidence}</pre>
    </details>
    {#if changed || invalidated}
      <p class="alert" role="status">{remaining?"The observation changed.":"This proposal expired."} Close and request a new review.</p>
    {:else}<div class="expiry"><span>Approval expires in {remaining}s</span><progress max={45} value={remaining}></progress></div>{/if}
    <div class="decide">
      <button disabled={pending||!remaining} onclick={()=>resolveTicket("decline")}>Decline</button>
      <button class="primary" disabled={!!busy||changed||invalidated} onclick={()=>resolveTicket("approve")}>{pending?"Recording…":"Approve paper "+r.side}</button>
    </div>
  {/if}
</dialog>

<style>
  .paper {
    --border:1px solid var(--color-border-default);
    display:grid;gap:10px;min-width:0;font-size:13px;
  }
  .box,dialog {border:1px solid var(--color-border-default);background:var(--color-surface-1);border-radius:9px;min-width:0;}
  .book,.identity b,.row,.pair,.voteHead,.expiry,.decide {display:flex;gap:10px;align-items:center;}
  .book,.row,.voteHead {justify-content:space-between;}
  .book {padding:14px 19px;background:linear-gradient(110deg,var(--color-brand-primary-soft),transparent 38%),var(--color-surface-1);}
  .book>div {display:grid;gap:6px;}
  .identity b{font-size:15px;letter-spacing:-.02em;}
  i {width:7px;height:7px;border-radius:50%;background:var(--color-warning);box-shadow:0 0 0 4px color-mix(in srgb,var(--color-warning) 12%,transparent);}
  .book strong,.pair strong {font:600 clamp(15px,1.45vw,24px) var(--font-mono);letter-spacing:-.04em;}
  p,span,dt {font:400 12px/1.52 var(--font-sans);color:var(--color-text-secondary);margin:0;}
  small {font:400 11px/1.45 var(--font-mono);color:var(--color-text-tertiary);}
  h2 {font:600 17px var(--font-sans);letter-spacing:-.025em;margin:0;}
  b {font-weight:600;}
  button,input,select {font:500 13px var(--font-sans);color:inherit;background:var(--color-surface-solid);border:1px solid var(--color-border-default);border-radius:6px;min-width:0;padding:9px 12px;}
  button,select,summary {cursor:pointer;}
  button:disabled {cursor:default;}
  a,summary,.accent {color:var(--color-brand-primary);font:500 12px var(--font-sans);}
  .accent,.style,.reload,dialog header button {background:transparent;padding:6px 9px;}
  .style {margin-left:auto;font-size:11px;}
  button:hover:not(:disabled),select:hover:not(:disabled) {border-color:var(--color-brand-primary);}
  .reload {display:grid;place-items:center;padding:8px;}
  svg {width:17px;height:17px;fill:none;stroke:currentColor;stroke-linecap:round;stroke-width:1.6;}
  .desk {display:grid;grid-template-columns:minmax(0,1fr) clamp(340px,31%,510px);gap:10px;}
  .chart {display:flex;flex-direction:column;overflow:hidden;}
  .pair {padding:10px 15px;border-bottom:var(--border);gap:14px;}
  .pair select {font-size:15px;padding:6px 8px;font-weight:600;}
  .plot {display:flex;flex-direction:column;min-height:clamp(297px,35dvh,510px);flex:1;padding:0 13px;}
  .empty {margin:auto;display:grid;justify-items:center;text-align:center;gap:14px;max-width:360px;padding:45px 16px;}
  .illustration {width:100%;height:clamp(110px,17vh,190px);position:relative;}
  .why {display:grid;gap:3px;}
  .why span {font:11px/1.5 var(--font-mono);}
  .why b {color:var(--color-chart-secondary);}
  .voteHead {padding:12px 16px 8px;border-top:var(--border);}
  .voting {display:grid;gap:6px;grid-template-columns:repeat(3,minmax(0,1fr));padding:0 12px 12px;}
  .voting button {display:grid;grid-template-columns:1fr auto;text-align:left;padding:9px 11px;gap:3px;}
  .voting small {grid-column:span 2;font-size:10.5px;}
  .voting span {font-weight:600;color:var(--color-text-primary);}
  .voting b {text-transform:uppercase;font:500 10px var(--font-mono);align-self:center;}
  .voting button[aria-pressed=true] {border-color:var(--color-brand-primary);background:var(--color-brand-primary-soft);}
  .composer {padding:18px;display:flex;gap:14px;flex-direction:column;}
  .composer .row {flex-wrap:wrap;}
  .switch {display:grid;grid-template-columns:1fr 1fr;background:var(--color-surface-solid);padding:3px;border-radius:7px;border:var(--border);}
  .switch button {color:var(--color-text-secondary);border:none;padding:7px;}
  .switch [aria-pressed=true] {color:var(--color-brand-primary);background:var(--color-brand-primary-soft);}
  label {display:grid;gap:6px;font-weight:500;font-size:12px;color:var(--color-text-secondary);}
  label input,label select {color:var(--color-text-primary);}
  label input {font:500 14px var(--font-mono);}
  .insight {border-block:var(--border);padding:12px 0;display:grid;gap:6px;}
  .insight strong {font-size:18px;letter-spacing:-.03em;}
  .up {color:var(--color-up);}
  .down {color:var(--color-down);}
  .terms {font-size:11.5px;}
  .primary {background:var(--color-brand-primary);color:var(--color-surface-solid);border-color:transparent;font-weight:600;padding:12px;}
  .primary:disabled {background:var(--color-surface-2);color:var(--color-text-tertiary);}
  .primary:hover:not(:disabled) {filter:brightness(1.12);}
  .composer .primary {margin-top:auto;}
  .policy {text-align:center;font-size:10px;}
  .notice,.alert {padding:10px 14px;font-size:12px;line-height:1.55;background:var(--color-brand-primary-soft);border-radius:6px;}
  .notice {color:var(--color-brand-primary);}
  .alert {color:var(--color-warning);background:color-mix(in srgb,currentColor 7%,transparent);}
  dialog {width:min(94vw,492px);max-height:91dvh;padding:21px;color:var(--color-text-primary);box-shadow:0 24px 90px #0007;}
  dialog[open] {display:grid;gap:13px;}
  dialog::backdrop {background:#030615a6;backdrop-filter:blur(5px);}
  dialog h2 {font-size:22px;}
  dialog header small {color:var(--color-warning);letter-spacing:.08em;}
  dialog header button {font-size:18px;padding:1px 7px;}
  dl {display:grid;grid-template-columns:1fr auto;gap:8px;margin:0;padding:14px;background:var(--color-surface-solid);border-radius:7px;}
  dd {margin:0;text-align:right;font:500 13px var(--font-mono);}
  pre {padding:10px;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--color-surface-solid);font:11px/1.55 var(--font-mono);}
  .expiry span {white-space:nowrap;}
  progress {accent-color:var(--color-brand-primary);height:6px;flex:1;min-width:0;}
  .decide button {flex:1;}
  .decide .primary {flex:2;}
  @media(max-width:1070px){.voting button{display:flex;flex-direction:column;}.voting b{align-self:flex-start;}.voting small{font-size:10px;}}
  @media(max-width:920px){
    .desk {grid-template-columns:minmax(0,1fr);}
    .book {display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:10px;padding:12px;}
    .identity {grid-column:1/4;}
    .reload {justify-self:end;grid-area:1/4;}
    .book p {grid-column:1/-1;}
    .plot {min-height:285px;}
  }
  @media(max-width:620px){
    .book {grid-template-columns:1fr 1fr;}
    .identity {grid-column:1;}
    .reload {grid-area:1/2;}
    .pair span {display:none;}
    .pair {gap:8px;padding:9px;}
    .pair select {font-size:13px;}
    .plot {padding:0 6px;}
    .voting {grid-template-columns:1fr;}
    .voting button {display:grid;grid-template-columns:1fr auto;padding:7px;}
    .voting small {grid-column:auto;}
    .voting small:last-child {text-align:right;}
    .voting b {text-align:right;}
    .policy {font-size:10px;}
    .composer {padding:14px;}
    dialog {padding:14px;}
    dl {padding:10px;gap:8px 4px;}
  }
</style>
