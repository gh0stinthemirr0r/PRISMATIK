<script lang="ts">
  import { requiredFeeds, type FeedPlan } from "$lib/newsGate";
  import { scanRequest, type PaperVotes } from "$lib/paperAI";
  import { sourceLabel } from "$lib/newsSources";
  import { references, webReports } from "$lib/references";
  import { instruments } from "$lib/markets";
  import WebSummary from "./WebSummary.svelte";
  import { attention } from "$lib/newsStudy";
  import { formatReading } from "$lib/feedPolicy";
  import { stamp } from "$lib/markets";
  import { selected } from "$lib/selection";
  let {plan, symbol, ai, votes, consent=$bindable(""), binding, disabled=false}:{
    plan:FeedPlan; symbol:string; ai:boolean; votes:PaperVotes|null; consent:string; binding:string; disabled?:boolean;
  }=$props();
  const prompt=$derived(!plan.blocked&&(!ai||votes)?scanRequest(plan.labels,ai&&votes?votes:undefined).prompt:"");
  const risk=$derived(plan.labels.some(l=>["elevated","new_period","event_risk","uncertain"].includes(l.activity)));
  const market=$derived(instruments.find(i=>i.symbol===symbol)?.market);
</script>
<div class="gate">
  <div class="title">
    <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.6" aria-hidden="true">
      <path d="M12 2 4 5v7c0 4 4 8 8 10 4-2 8-6 8-10V5Z"/><path d="M7 12h3l2-4 2 8 1-4h2"/>
    </svg>
    <b>OpenAI news scan</b><small>Required</small>
  </div>
  {#if plan.blocked}
    <p>{plan.blocked}</p>
    <div class="feeds">
      {#each requiredFeeds(symbol) as id}<a href={"/workspace/integrations?provider="+id}>{sourceLabel(id)} ↗</a>{/each}
    </div>
  {:else}
    {#each plan.labels as item,i}
      {@const reading=item.id==="openai-web"?undefined:$references[item.id]?.reading}
      {@const comparison=reading&&attention(reading,reading.observedAt)}
      <div class="label">
        <span>{item.id==="openai-web"?"OpenAI · "+symbol+" web research":sourceLabel(item.id)}</span><b>{item.activity.replace("_"," ")}</b>
        {#if reading}<span>{formatReading(reading)}{comparison?" · "+comparison.ratio.toFixed(2)+"× prior share":""}</span>{/if}
        <small>{stamp(plan.sources[i].observedAt).slice(11)}</small>
      </div>
    {/each}
    {#if risk}<p class="risk">Event risk or uncertain evidence requires a hold. This scan can only return a hold.</p>{/if}
    {#if plan.labels.some(l=>l.id==="openai-web")&&$webReports[symbol]}
      <details><summary>Read the cited research</summary><WebSummary report={$webReports[symbol]!}/></details>
    {/if}
    {#if prompt}
      <details><summary>Exact OpenAI request</summary>
        <p>One scan uses your ChatGPT plan. Source IDs can reveal the market or issuer. No article text, prices, balances or imported history are shared.</p>
        <pre>{prompt}</pre>
      </details>
      <label><input type="checkbox" {disabled} checked={!!binding&&consent===binding}
        onchange={e=>consent=e.currentTarget.checked?binding:""}/>
        I have permission to share these feed labels{ai?" and anonymous votes":""} with OpenAI for this scan.</label>
    {/if}
  {/if}
  <a href={"/workspace?market="+market+"&asset="+symbol+"&interval="+$selected.interval+"&view=command&research="+symbol}>Research {symbol} on the web ↗</a>
</div>
<style>
  .gate{display:grid;gap:8px;padding:12px;border:1px solid var(--color-border-default);border-radius:7px;background:linear-gradient(120deg,var(--color-brand-primary-soft),transparent 90%),var(--color-surface-0);font:12px/1.45 var(--font-sans);min-width:0}
  .title,.label,.feeds,label{display:flex;flex-wrap:wrap;align-items:center;gap:7px}
  .title{font-size:13px}
  .title svg,.label b{color:var(--color-chart-secondary)}
  .title small,.label small{margin-left:auto}
  .label{border-block-start:1px solid var(--color-border-default);padding-top:7px;gap:4px 7px}
  .label span:first-child{flex-basis:100%;font:500 12px var(--font-sans);color:var(--color-text-primary)}
  small,.label,pre{font:11px/1.45 var(--font-mono);color:var(--color-text-secondary)}
  p{margin:0;color:var(--color-text-secondary)}
  .risk{color:var(--color-warning)}
  a,summary{cursor:pointer;color:var(--color-brand-primary);font-weight:500}
  label{flex-wrap:nowrap;align-items:flex-start;cursor:pointer}
  input{margin:2px 0 0;accent-color:var(--color-brand-primary);flex:none}
  pre{max-height:170px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--color-surface-solid);padding:9px;margin:6px 0}
  details{min-width:0}
</style>
