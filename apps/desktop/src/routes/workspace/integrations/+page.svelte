<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import { onMount } from "svelte";
  import { WorkspaceShell } from "@prismatik/ui";
  import ExperiencesNav from "$lib/ExperiencesNav.svelte";
  import { stocksDesk } from "$lib/destinations";
  import { enable, feeds, issues, marketChecks, requestSnapshot, temporaryFeeds } from "$lib/feed";
  import { changeKraken, inspectKraken, reviewLabel, reviewState, type KrakenStatus, type KrakenAction } from "$lib/krakenReview";
  import { instruments, stamp, type Market } from "$lib/markets";
  import { contextCooldown, contextSchema, isContextProvider, isNews, isRelease, studyLink } from "$lib/context";
  import { formatReading, missing, verified, venue, type Readiness } from "$lib/feedPolicy";
  import { contextStatus, faults, references, toggleContext, validateContext,newsReadyAt,newsArchive,archiveProblem } from "$lib/references";
  import {activeCollector,describeStatus} from "$lib/newsHistory";
  import NewsHistory from "../../../components/NewsHistory.svelte";
  import KrakenSwitch from "$lib/KrakenSwitch.svelte";
  import KrakenReview from "../../../components/KrakenReview.svelte";
  import Assistant from "../../../components/Assistant.svelte";
  import { CATEGORIES, INTEGRATIONS, accessLabel, filterIntegrations, type CategoryFilter, type IntegrationDefinition } from "$lib/integrations";

  let info=$state.raw<Readiness|null>(null);
  let setup=$state<{built:boolean;session:boolean}|null>(null);
  let loading=$state(false),now=$state(0);
  let running=$state<Record<string,boolean>>({});
  let kind=$state("All"),category=$state<CategoryFilter>("All"),query=$state(""),publicOnly=$state(false);
  let selected=$state.raw<IntegrationDefinition>();
  let dialog:HTMLDialogElement;
  let compare=$state(["kraken","alpaca"]);
  const lifetime=new AbortController();
  const checks:Partial<Record<Market,AbortController>>={};
  const kraken=INTEGRATIONS.find(p=>p.id==="kraken")!;
  let access=$state.raw<KrakenStatus|null>(null);
  let changing=$state(false),notice=$state(""),failed=$state(false);
  const phase=$derived(access&&reviewState(access,now));
  const canCheck=$derived(!!access?.built&&access.store&&phase==="configured");
  const localExpiry=$derived(access?.until&&!access.standing?new Date(phase==="early"?access.from:access.until).toLocaleString(undefined,{
    month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"
  }):"");
  const list=$derived(filterIntegrations(query,category,publicOnly).filter(p=>kind==="All"||
    (kind==="Markets"?venue(p.id):kind==="Context"?isContextProvider(p.id):active(p.id))));
  const count=$derived(INTEGRATIONS.filter(p=>active(p.id)).length);
  const managed=$derived(activeCollector($newsArchive?.status,now));
  function active(id:string){
    const m=venue(id);
    return m?$feeds[m]:isContextProvider(id)&&!!$references[id]?.on;
  }
  function ready(id:string){
    const m=venue(id);
    if(m==="crypto"&&(!canCheck||changing))return false;
    if(isNews(id)&&managed)return !!$references[id]?.collector&&verified(id,now,undefined,$references[id]);
    return m?verified(id,now,$marketChecks[m]):isContextProvider(id)&&!missing(id,info)&&verified(id,now,undefined,$references[id]);
  }
  function problem(id:string){
    if(isNews(id)&&managed)return $newsArchive?.status?.source===id?describeStatus($newsArchive.status,now):"Awaiting collector";
    const m=venue(id);
    if(m){
      if(m==="crypto"){
        if(!access)return "Recheck local Kraken setup";
        if(phase!=="configured")return reviewLabel(access,now);
        if(!access.built)return "Install the local market reader";
        if(!access.store)return "Set the observation directory";
      }
      const error=$marketChecks[m]?.issue;
      if(error)return issues[error];
      if(m==="stocks"&&setup&&!setup.session)return setup.built?"Start your local IEX relay":"Build the IEX connector";
    }
    if(isContextProvider(id)){
      const error=$references[id]?.issue;
      return missing(id,info)||(error?faults[error]:"");
    }
    return "";
  }
  function observed(id:string){
    const m=venue(id);
    return m?$marketChecks[m]?.at:isContextProvider(id)?$references[id]?.reading?.observedAt:undefined;
  }
  async function check(m:Market){
    if(running[m]||document.hidden||lifetime.signal.aborted||(m==="crypto"&&(!canCheck||changing)))return;
    const controller=new AbortController();
    checks[m]=controller;
    running[m]=true;
    try{
      const asset=instruments.find(a=>a.market===m)!;
      const timeout=AbortSignal.timeout(29000);
      await requestSnapshot(asset,5,AbortSignal.any([lifetime.signal,controller.signal,timeout]),true);
      if(timeout.aborted&&!lifetime.signal.aborted&&!controller.signal.aborted)marketChecks.update(all=>({...all,[m]:{at:Date.now(),issue:"unavailable"}}));
      now=Date.now();
    }finally{
      if(checks[m]===controller){delete checks[m];running[m]=false;}
    }
  }
  function stopCheck(m:Market){
    checks[m]?.abort();
    delete checks[m];
    running[m]=false;
  }
  async function review(action:KrakenAction,confirmed:boolean){
    if(!access||changing||loading||!confirmed||document.hidden)return;
    changing=true;
    failed=false;
    notice="Checking the local review record…";
    stopCheck("crypto");
    marketChecks.update(all=>({...all,crypto:undefined}));
    try{
      access=await changeKraken(access,action,confirmed,lifetime.signal);
      now=Date.now();
      if(action==="revoke"){
        enable("crypto",false);
        notice="Permission revoked. Kraken updates are off.";
      }else notice="Permission confirmed on this device.";
    }catch{
      access=null;
      failed=true;
      notice="Could not confirm the change. Recheck setup to see the current permission.";
    }finally{changing=false;}
    if(!failed&&action!=="revoke"&&canCheck)await check("crypto");
  }
  async function inspect(){
    if(loading||changing)return;
    loading=true;
    failed=false;
    notice="";
    const signal=lifetime.signal;
    const status=contextStatus(signal);
    const local=inspectKraken(signal).catch(()=>null);
    try{
      const res=await terminalFetch("/__market/setup/alpaca",{method:"POST",headers:{"X-Prismatik-Desk":"1"},
        credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])});
      const data=await res.json();
      setup=res.ok&&typeof data?.built==="boolean"&&typeof data?.session==="boolean"?data:null;
    }catch{setup=null;}
    [info,access]=await Promise.all([status,local]);
    now=Date.now();
    loading=false;
  }
  function view(p?:IntegrationDefinition){
    selected=p;
    dialog.showModal();
    dialog.scrollTop=0;
  }
  function env(id:string){return "PRISMATIK_"+id.toUpperCase().replaceAll("-","_");}
  onMount(()=>{
    now=Date.now();
    void inspect().then(()=>{
      for(const m of ["crypto","stocks"] as const){
        if($feeds[m]&&!verified(m==="crypto"?"kraken":"alpaca",now,$marketChecks[m]))void check(m);
      }
    });
    const params=new URL(location.href).searchParams;
    if(params.get("news")==="us"){category="Information";query="US news";}
    const show=INTEGRATIONS.find(p=>p.id===params.get("provider"));
    if(show)view(show);
    const visibility=()=>{
      if(document.hidden){stopCheck("crypto");stopCheck("stocks");}
    };
    document.addEventListener("visibilitychange",visibility);
    const timer=setInterval(()=>{
      now=Date.now();
      if(document.hidden)return;
      for(const m of ["crypto","stocks"] as const){
        const prior=$marketChecks[m];
        const retryable=!prior?.issue||["unavailable","busy","data"].includes(prior.issue);
        if(!loading&&$feeds[m]&&retryable&&(!prior||now-prior.at>=30000)&&!running[m])void check(m);
      }
    },1000);
    return ()=>{lifetime.abort();clearInterval(timer);document.removeEventListener("visibilitychange",visibility);};
  });
</script>

<svelte:head><title>Feeds · PRISMATIK</title></svelte:head>

{#snippet mark(p:IntegrationDefinition)}
  <span class="mark" aria-hidden="true" style:--brand={p.accent}>{p.code}</span>
{/snippet}

{#snippet control(p:IntegrationDefinition,detail=false)}
  {@const id=p.id}
  {@const m=venue(id)}
  {@const ref=isContextProvider(id)?$references[id]:undefined}
  {@const busy=m?running[m]:ref?.checking}
  {@const wait=Math.max(0,Math.ceil((Math.max(ref?.attempt?ref.attempt+contextCooldown(id):0,isNews(id)?$newsReadyAt:0)-now)/1000))}
  <div class="control">
    {#if m==="crypto"&&(!canCheck||changing)}
      {#if !detail}
        <button class="verify" onclick={()=>view(p)}>Review access</button>
      {/if}
      {#if active(id)&&!changing}<button onclick={()=>{stopCheck(m);enable(m,false);}}>Stop</button>{/if}
    {:else if ready(id)}
      {#if m}
        <KrakenSwitch market={m}/>
      {:else if isContextProvider(id)}
        <button class="switch" role="switch" aria-checked={active(id)} aria-label={p.name+" context feed"}
          onclick={()=>{if(isContextProvider(id))toggleContext(id);}}>{active(id)?"On":"Off"} <i></i></button>
      {/if}
    {:else if busy}
      <span role="status">Checking…</span>
      {#if m&&active(id)}<button onclick={()=>{stopCheck(m);enable(m,false);}}>Stop</button>{/if}
    {:else}
      {#if m}
        <button class="verify" onclick={()=>check(m)} aria-label={"Validate "+p.name}>Validate</button>
      {:else if isNews(id)&&managed}
        <a href={studyLink(id)}>View history ↗</a>
      {:else if isContextProvider(id)&&!missing(id,info)}
        <button class="verify" aria-label={"Validate "+p.name} disabled={wait>0}
          onclick={()=>{if(isContextProvider(id))void validateContext(id,lifetime.signal);}}>{wait?wait+"s":"Validate"}</button>
      {:else}
        <button onclick={()=>view(p)} aria-label={"Set up "+p.name}>Set up →</button>
      {/if}
      {#if active(id)}
        <button onclick={()=>{if(m)enable(m,false);else if(isContextProvider(id))toggleContext(id);}}>Stop</button>
      {/if}
    {/if}
  </div>
{/snippet}

<WorkspaceShell>
  {#snippet sidebar()}<ExperiencesNav active="integrations"/>{/snippet}
  <div class="directory">
    <header>
      <h1>Feeds <span>· {count} enabled</span></h1>
      <div class="tools">
        <button onclick={inspect} disabled={loading||changing}>{loading?"Checking setup…":"Recheck setup"}</button>
        <button class="primary" onclick={()=>view()}>Compare providers</button>
      </div>
    </header>
    {#if $temporaryFeeds.crypto||$temporaryFeeds.stocks}
      <p class="temporary" role="status">Storage unavailable. Changes to market switches may be lost when you close this tab.</p>
    {/if}
    {#if $newsArchive?.status||$archiveProblem}
      <NewsHistory {now} topic="gdelt-us-stocks" compact/>
    {/if}
    <div class="top">
      <section class="guide">
        <small>MARKET ACCESS · PUBLIC USD SPOT</small>
        <div class="summary">
          {@render mark(kraken)}
          <div>
            <h2>Kraken</h2>
            <p>{access?reviewLabel(access,now):loading?"Checking local permission…":"Status unavailable"}</p>
          </div>
          <button class="verify" aria-haspopup="dialog" onclick={()=>view(kraken)}>
            {phase==="configured"?"Manage access":"Review access"} →
          </button>
        </div>
        {#if localExpiry}<small class="expiry">{phase==="early"?"Starts":phase==="expired"?"Expired":"Expires"} {localExpiry} · local time</small>{/if}
        {#if notice}<p class:failed role="status">{notice}</p>{/if}
        <p>{phase==="configured"?"Your switch controls price updates. Changing it leaves the permission in place.":
          phase==="missing"||phase==="expired"?"Approve access for 24 hours or until revoked. Permission never renews automatically.":
          "Review local permission and the connector before validating public prices."}</p>
        <div class="links">
          <a href="/workspace">Intelligence center ↗</a>
          <a href={studyLink("gdelt-us-stocks")}>US news trends ↗</a>
        </div>
      </section>
      <Assistant settings/>
    </div>
    <section class="catalog">
      <p class="explain">Validate a read-only sample to use a feed. Market switches and recurring context choices are saved on this device. Source policies still apply.</p>
      <div class="tools filters">
        <input type="search" aria-label="Search integrations" placeholder="Find a provider or capability" bind:value={query}/>
        <select aria-label="Provider category" bind:value={category}>
          {#each CATEGORIES as c}<option value={c}>{c==="All"?"All categories":c}</option>{/each}
        </select>
        <label><input type="checkbox" bind:checked={publicOnly}/>Public only</label>
        <div class="tabs">
          {#each ["All","Markets","Context","Enabled"] as group}
            <button aria-pressed={kind===group} onclick={()=>kind=group}>{group}</button>
          {/each}
        </div>
      </div>
      <div class="row labels" aria-hidden="true"><span>Provider</span><span>Coverage</span><span>Connection</span><span>Use in workspace</span></div>
      {#each list as p (p.id)}
        {@const id=p.id}
        {@const m=venue(id)}
        {@const valid=ready(id)}
        {@const at=observed(id)}
        {@const issue=problem(id)}
        {@const busy=m?running[m]:isContextProvider(id)&&$references[id]?.checking}
        {@const waiting=isContextProvider(id)&&active(id)&&!busy&&!issue&&!$references[id]?.reading}
        <div class="row">
          <button class="identity" aria-label={p.name+" details"} aria-haspopup="dialog" onclick={()=>view(p)}>
            {@render mark(p)}<span><b>{p.name} ↗</b><small>{accessLabel(p)} · {m?"Market":"Context"}</small></span>
          </button>
          <div class="coverage">{p.probe??(m==="stocks"?"US equities · IEX":"USD spot · Kraken")}
            {#if m==="stocks"}<a href="/workspace?market=stocks&setup=alpaca">Set up Alpaca IEX →</a>
            {:else if m}<a href="/workspace?market=crypto&asset=BTC">Open crypto →</a>
            {:else}<small>Every {p.cadence} when on</small>{/if}
          </div>
          <div class="state" class:valid class:issue={!!issue&&!valid&&!loading}>
            <b>{busy?"Checking":valid?"Validated":loading?"Checking setup":waiting?"Waiting for next refresh":issue?m?"Needs attention":issue:"Awaiting validation"}</b>
            {#if valid&&at}<small>{active(id)?"On":"Off"} · {stamp(at).slice(11)}</small>
            {:else if issue&&m&&!busy}<small>{issue}</small>
            {:else if !busy}<small>{m?"Fresh sample required":active(id)?"Switch on · No current reading":"Read-only metric"}</small>{/if}
          </div>
          {@render control(p)}
        </div>
      {:else}
        <p class="empty">No matching feeds. <button onclick={()=>{query="";publicOnly=false;category="All";kind="All";}}>Reset filters</button></p>
      {/each}
      <footer><span>{list.length} of {INTEGRATIONS.length} feeds</span><small>Verified access is scoped to the checked endpoint. Provider data may be delayed.</small></footer>
    </section>
  </div>
</WorkspaceShell>

<dialog bind:this={dialog} aria-labelledby="feed-heading" onclose={()=>selected=undefined}>
  <header>
    {#if selected}{@render mark(selected)}{/if}
    <h2 id="feed-heading">{selected?.name??"Compare providers"}</h2>
    <button class="close" aria-label="Close" onclick={()=>dialog.close()}>×</button>
  </header>
  {#if selected}
    {@const p=selected}
    {@const id=p.id}
    {@const m=venue(id)}
    {@const context=isContextProvider(id)?id:null}
    {@const reading=context?$references[context]?.reading:null}
    <p>{p.scope}</p>
    {#if id==="kraken"}
      {#key access}
        <KrakenReview status={access} {now} busy={changing||loading} refresh={inspect} apply={review}/>
      {/key}
      {#if notice}<p class:failed role="status">{notice}</p>{/if}
    {/if}
    <div class="status">
      <b>{m&&running[m]?"Checking market data…":ready(id)?active(id)?"Validated · On":"Validated · Off":problem(id)||"Check a current sample"}</b>
      {#if !context||!missing(context,info)||ready(id)}{@render control(p,true)}{/if}
    </div>
    {#if context}
      {#if isNews(id)}
        <p>News tests whether unusual coverage precedes a larger {id==="gdelt"?"BTC":"SPY"} move over the next hour. Enable this topic and {id==="gdelt"?"Kraken":"Alpaca IEX"} for live observation. GDELT topics share a request budget. Rate limits pause collection for at least five minutes.</p>
        <a href={studyLink(id)}>Explore the news study →</a>
      {:else if isRelease(id)}
        <p>After validation, switch this feed on to track new observations in this workspace. Only GDELT uses the separate background archive.</p>
        <a href={studyLink(id==="finnhub-crypto"?"gdelt":id==="bls-cpi"?"gdelt-us-prices":"gdelt-us-stocks")+"&panel=sources&anchor="+id}>Compare news sources →</a>
      {:else if id==="alpha-vantage"||id==="finnhub"}
        <p>This connection supplies a quote. Strategy Arena can separately analyze authorized, normalized news counts from {p.name} using a local file.</p>
        <a href={studyLink("gdelt-us-stocks")}>Test local news history →</a>
      {/if}
      {#if reading&&ready(id)}
        <h2>{reading.metric} · {formatReading(reading)}</h2>
        <p>Observed {stamp(reading.observedAt)}{reading.asOf?" · Source date "+reading.asOf:""}</p>
        <code>SHA-256 {reading.hash}</code>
      {/if}
      {#if isNews(id)&&managed}
        <p>The local collector handles requests. The switch controls this topic in your workspace. Stopping the background collector is a separate action under Collector controls.</p>
      {:else}
      <h3>Connect the local reader</h3>
      <ol>
        <li>Build the read-only connector in the repository root.
          <code>cargo build --locked -p prismatik-application --bin context_desk</code></li>
        <li>Review the provider’s terms and request limits. Configure an absolute path to your authorized metadata-only policy with source ID <b>{id}</b>.
          <code>{env(id)}_POLICY</code></li>
        <li>Set <b>PRISMATIK_MARKET_STORE</b> to an absolute private directory for observation timestamps, request metadata and hashes.</li>
        {#if contextSchema[context].keyed}
          <li>Provide {id==="sec-edgar"||id==="sec-filings"?"your approved organization and role contact as the SEC User-Agent":id==="coingecko"?"a CoinGecko Demo key":"your provider key"} to the local server only.
            <code>{env(id)}_KEY</code>Keep it out of the browser, repository and shared files.</li>
        {/if}
        <li>Restart the local server after changing its environment. Choose <b>Recheck setup</b>, then <b>Validate</b>. Switching on refreshes one metric every {p.cadence} while the workspace is visible.</li>
      </ol>
      <p>This connector cannot supply trade prices or change your paper account. Failed checks withhold readings. Review any access errors before enabling it again.</p>
      {/if}
    {:else if m==="stocks"}
      <p>Keep your paper credentials in the local connector. Stale trades, including outside the session, cannot authorize a paper ticket.</p>
      <a href="/workspace?market=stocks&setup=alpaca">Start guided IEX setup →</a>
      <a href={stocksDesk}>Open US stocks →</a>
    {:else}
      <p>Kraken public data requires no account keys. Validation checks spot quotes and BTC candles under your current policy.</p>
      <a href="/workspace?market=crypto&asset=BTC">Open crypto →</a>
    {/if}
    <footer>
      <a href={p.docsUrl} target="_blank" rel="noreferrer">Provider docs ↗</a>
      <button onclick={()=>{compare=[id,id==="kraken"?"alpaca":"kraken"];selected=undefined;}}>Compare with…</button>
    </footer>
  {:else}
    <div class="pair">
      {#each compare as id,i}
        {@const p=INTEGRATIONS.find(item=>item.id===id)!}
        <div>
          <select aria-label={i?"Second provider":"First provider"} bind:value={compare[i]}>
            {#each INTEGRATIONS as option}
              <option value={option.id} disabled={option.id===compare[1-i]}>{option.name}</option>
            {/each}
          </select>
          <h3>{p.availability}</h3>
          <p>{p.scope}</p>
          <h3>{accessLabel(p)}</h3>
          <p>{p.cadence}</p>
          <p>{p.nextStep}</p>
          <button onclick={()=>selected=p}>{p.name} details</button>
        </div>
      {/each}
    </div>
  {/if}
</dialog>
<style>
  .directory,dialog{--line:var(--color-border-default);--accent:var(--color-brand-primary);--sub:var(--color-text-secondary);--pane:var(--color-surface-1);color:var(--color-text-primary);font:13px/1.48 var(--font-sans)}
  .directory{padding:clamp(12px,1.9vw,32px);max-width:1600px;margin:auto;container-type:inline-size}
  header,.tools,label,.tabs,footer,.status,.control,.identity,.state b{display:flex;align-items:center;gap:10px}
  header,footer,.status{justify-content:space-between;flex-wrap:wrap}
  h1,h2,p{margin:0}h1{font-size:27px;letter-spacing:-.04em}h1 span{font:500 12px var(--font-mono);color:var(--sub)}
  h2{font:600 17px var(--font-sans);letter-spacing:-.02em}h3{font-size:14px;margin:14px 0 6px}
  small{color:var(--sub);display:block;font:400 11.5px/1.5 var(--font-sans)}
  button,input,select{font:500 12px var(--font-sans);color:inherit;background:var(--color-surface-solid);padding:8px 12px;border:1px solid var(--line);border-radius:6px;cursor:pointer}
  button:hover,button[aria-pressed=true]{color:var(--accent);background:var(--color-brand-primary-soft)}
  button:disabled{opacity:.6;cursor:default}
  a{color:var(--accent);display:block;font-size:12px;text-decoration:none}a:hover{text-decoration:underline}
  .primary,.primary:hover{background:var(--accent);color:var(--color-surface-0);font-weight:600}
  .top{display:grid;grid-template-columns:1.8fr 1fr;gap:12px;margin:16px 0 12px}
  section{border:1px solid var(--line);background:var(--pane);border-radius:10px}
  .guide{display:grid;gap:9px;padding:17px 21px;align-content:center;border-color:transparent;
    background:radial-gradient(ellipse 72% 120% at 0 0,color-mix(in srgb,var(--light-split) calc(16% * var(--light-power)),transparent),transparent) padding-box,
      linear-gradient(var(--pane),var(--pane)) padding-box,var(--light-rim) border-box}
  .guide small,.labels{letter-spacing:.08em;color:var(--color-chart-secondary);font:500 10px var(--font-mono)}
  .summary,.links{display:flex;align-items:center;flex-wrap:wrap;gap:9px}
  .summary button{margin-left:auto}.summary h2{font-size:18px}
  .guide small.expiry{color:var(--sub);letter-spacing:0;font-size:11px}
  .links{gap:6px 16px}
  .explain{padding:14px 17px 0;font-size:12px}
  .failed,.temporary{color:var(--color-warning)}.temporary{margin-top:10px}
  p,li{color:var(--sub)}
  .guide p{max-width:78ch}
  .filters{padding:14px 17px;flex-wrap:wrap}
  input[type=search]{flex:1 1 190px;cursor:text;min-width:0}
  label{gap:6px;color:var(--sub);font-size:12px;white-space:nowrap;cursor:pointer}
  input[type=checkbox]{width:15px;height:15px;margin:0;accent-color:var(--accent)}
  .tabs{gap:3px;margin-left:auto}.tabs button{border:none;background:transparent}
  .tabs button[aria-pressed=true]{background:var(--color-brand-primary-soft)}
  .row{display:grid;grid-template-columns:1.15fr 1fr 1.1fr minmax(155px,.85fr);align-items:center;gap:12px;padding:10px 18px;border-top:1px solid var(--line)}
  .row:hover{background:color-mix(in srgb,var(--pane) 90%,var(--accent))}
  .labels{color:var(--sub);text-transform:uppercase;background:var(--color-surface-solid)}
  .labels span:last-child{text-align:right}
  .identity{font-size:14px;background:transparent;border:none;text-align:left;padding:0}
  .mark{border-radius:9px;display:grid;place-items:center;width:36px;height:36px;flex:none;background:color-mix(in srgb,var(--brand) 11%,transparent);border:1px solid color-mix(in srgb,var(--brand) 36%,transparent);color:color-mix(in srgb,var(--color-text-primary) 45%,var(--brand));font:600 13px var(--font-mono)}
  .state{min-width:0;overflow-wrap:anywhere}.state b{font:500 12px var(--font-sans);gap:7px}
  .state b:before{content:"";width:6px;height:6px;flex:none;background:currentColor;border-radius:50%}
  .state small{padding-left:13px}.valid b{color:var(--color-up)}.issue b{color:var(--color-warning)}
  .control{justify-content:flex-end;flex-wrap:wrap;gap:6px}
  .switch{display:flex;gap:8px;align-items:center}.switch i{display:flex;background:var(--color-chart-muted);padding:3px;width:32px;border-radius:12px}
  .switch i:after{content:"";width:12px;height:12px;border-radius:50%;background:var(--color-surface-1)}
  .switch[aria-checked=true] i{background:var(--accent)}.switch[aria-checked=true] i:after{transform:translateX(14px)}
  .verify{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 45%,transparent)}
  footer,.empty{color:var(--sub);padding:13px 17px;border-top:1px solid var(--line)}
  dialog{border:1px solid var(--color-border-strong);border-radius:12px;width:min(560px,95vw);padding:19px 23px;background:var(--pane);overflow-wrap:anywhere;max-height:90dvh}
  dialog::backdrop{background:#060713aa;backdrop-filter:blur(6px)}
  dialog h2{flex:1}dialog header{margin-bottom:14px}.close{font-size:18px;padding:3px 10px}
  dialog p,li,dialog>a{margin:10px 0}.status{padding:11px;background:var(--color-surface-solid);border-radius:8px;margin:12px 0}
  .status b{flex:1;min-width:140px;font-size:12px}
  code{display:block;padding:7px;font:11.5px/1.5 var(--font-mono);background:var(--color-surface-0);border-radius:5px;margin:6px 0;color:var(--color-text-primary)}
  ol{padding-left:19px}dialog footer{margin-top:14px;padding:12px 0 0}
  .pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}.pair select{width:100%}
  @container(max-width:840px){
    .top{grid-template-columns:1fr 1fr}.row{grid-template-columns:1fr 1fr;gap:10px 12px}.labels{display:none}.coverage{text-align:right}
    .filters{justify-content:space-between}.tabs{width:100%;justify-content:space-between}
  }
  @container(max-width:580px){
    .summary button{margin-left:0}.guide{padding:14px}
    .top{grid-template-columns:1fr}.row{padding:13px 10px;grid-template-columns:minmax(0,1fr) auto}.identity{font-size:13px}.mark{height:29px;width:29px}
    .coverage{font-size:11px;max-width:140px}.state small{font-size:11px}.state b{font-size:11px}.control :global([role=switch]){font-size:11px;gap:5px;padding-inline:7px}
    .filters{padding:11px;gap:9px}.tabs button{padding:6px}.tabs{gap:2px}
  }
</style>
