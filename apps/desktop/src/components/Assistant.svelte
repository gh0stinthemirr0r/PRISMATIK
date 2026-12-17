<script lang="ts">
  import {onDestroy} from "svelte";
  import {coachRequest as request} from "$lib/localTab";
  import {lesson,questions,type AssistantStatus,type RuleId} from "$lib/lessons";
  import {effortNames,retainSelection,type Effort} from "$lib/modelChoice";
  import ModelSelector from "./ModelSelector.svelte";
  let {rule="trend",settings=false,accountOnly=false,copilot=false,onClose}: {
    rule?:RuleId;settings?:boolean;accountOnly?:boolean;copilot?:boolean;onClose?:()=>void
  }=$props();
  let box:HTMLDialogElement;
  let status=$state<AssistantStatus>({state:"off"});
  let busy=$state(false);
  let message=$state("");
  let answer=$state("");
  let topic=$state(0);
  let model=$state(0);
  let effort=$state<Effort>("default");
  let chosen=$state<RuleId>("trend");
  let retryLink=$state("");
  let active=$state(false);
  let controller=$state.raw<AbortController>();
  let generation=0;
  let timer:ReturnType<typeof setTimeout>;
  const connected=$derived(status.state==="connected");
  const pending=$derived(status.state==="pending");
  const prompts:Record<RuleId,string>={hold:"Buy & hold",trend:"SMA trend",breakout:"Breakout",reversion:"Mean reversion"};
  const feedback:Record<string,string>={
    failed:"Account verification or model access failed. Check your plan and the local connection.",
    expired:"This session expired. Reconnect to continue.",
    declined:"Access was declined. No model is connected.",
    offline:"PRISMATIK is in offline mode. AI requests are disabled.",
    unavailable:"The connector is unavailable. Start the local PRISMATIK server and try again.",
    busy:"A request is already in progress or the last one just finished. Try again shortly.",
    limit:"The plan usage limit was reached. Check usage in ChatGPT before trying again.",
    denied:"Permission denied. Check your ChatGPT plan access.",
    incomplete:"The response was incomplete. Partial output was discarded.",
    models:"Choose a model and effort available on this account."
  };
  function failure(e:unknown){
    const key=e instanceof Error ? e.message:"";
    message=Object.hasOwn(feedback,key)?feedback[key]:feedback.unavailable;
    if(key==="expired")status={state:"expired",registered:true};
  }
  function schedule(){
    clearTimeout(timer);
    if(!active)return;
    if(pending)timer=setTimeout(()=>void refresh(),1500);
    else if(connected && status.expires)timer=setTimeout(()=>void refresh(),Math.max(1000,status.expires-Date.now()+100));
  }
  async function refresh(action="status"){
    const token=++generation;
    busy=action!=="status" || !pending;
    try{
      const state=await request(action);
      if(token!==generation)return;
      if(!retainSelection(status,state,model,effort)){model=0;effort="default";answer="";}
      status=state;
      if(!pending)retryLink="";
      message="";
    }catch(e){
      if(token!==generation)return;
      if(action==="status")status={state:"unavailable"};
      failure(e);
    }finally{if(token===generation){busy=false;schedule();}}
  }
  export function open(){
    chosen=rule;
    active=true;
    answer="";message="";
    box.showModal();
    void refresh();
  }
  function close(){
    active=false;generation++;clearTimeout(timer);
    controller?.abort();controller=undefined;busy=false;answer="";retryLink="";
  }
  onDestroy(close);
  async function connect(fresh:boolean){
    const token=++generation;
    busy=true;message="";retryLink="";
    const popup=window.open("about:blank","_blank");
    if(popup)popup.opener=null;
    try{
      const result=await request(fresh?"new":"returning");
      if(token!==generation){popup?.close();return;}
      if(result.state==="offline"){status=result;popup?.close();return;}
      const url=new URL(result.url);
      if(url.origin!=="https://auth.openai.com"||url.pathname!=="/api/accounts/authorize")throw new Error();
      status={...status,state:"pending"};
      retryLink=url.href;
      if(popup&&!popup.closed)popup.location.replace(url.href);
    }catch(e){popup?.close();if(token===generation)failure(e);}
    finally{if(token===generation){busy=false;schedule();}}
  }
  async function ask(){
    const token=++generation;
    clearTimeout(timer);
    busy=true;message="";answer="";
    const run=new AbortController();controller=run;
    try{
      const result=await request(["lesson",model,chosen,topic].join("/"),AbortSignal.any([run.signal,AbortSignal.timeout(65000)]),effort);
      if(token===generation && typeof result.text==="string")answer=result.text;
      else if(result.state==="offline")status=result;
    }catch(e){if(token===generation&&!run.signal.aborted)failure(e);}
    finally{if(token===generation){busy=false;controller=undefined;schedule();}}
  }
</script>

{#if settings}
  <section class="settings" id="openai">
    <h2>Strategy assistant</h2>
    <p>Use your ChatGPT plan to explore the rules, test assumptions and understand costs.</p>
    <button class="launch" onclick={open} aria-haspopup="dialog">OpenAI settings <span>↗</span></button>
  </section>
{/if}
<dialog bind:this={box} onclose={()=>{close();onClose?.();}} aria-labelledby="assistant-title">
  <header><div><small>OPENAI &nbsp; / &nbsp; {copilot?"COPILOT":accountOnly?"PAPER TRADING":"STRATEGY LAB"}</small><h2 id="assistant-title">{accountOnly?"ChatGPT access":"Strategy assistant"}</h2></div>
    <button class="x" aria-label="Close assistant" onclick={()=>box.close()}>×</button>
  </header>
  <div class="content">
    {#if connected}
      <div class="row"><strong>Using ChatGPT plan</strong>
        <a target="_blank" rel="noreferrer" href="https://chatgpt.com/settings/usage">Manage usage ↗</a>
      </div>
      {#if !accountOnly}
        <ModelSelector {status} bind:model bind:effort task="lesson" disabled={busy}
          onchange={()=>{answer="";message="";}}/>
      {/if}
    {:else}
      <p>Connect an eligible ChatGPT plan to review a strategy. Your plan’s usage limits apply. You can use every local calculation without signing in.</p>
    {/if}
    {#if copilot}
      <p class="fine">OpenAI briefs use three anonymous rule votes. Web research sends a public instrument and a fixed search request. Review the request before sending. Sign-in alone starts no search.</p>
    {:else if accountOnly}
      <p class="fine">Both methods require a news scan. After you confirm sharing, ChatGPT receives source IDs and activity labels. OpenAI rule selection also sends three anonymous votes. ChatGPT cannot see your balance, set order terms or approve trades.</p>
    {:else}
    <div class="fields">
      <label>Rule
        <select disabled={busy} bind:value={chosen} onchange={()=>answer=""}>
          {#each Object.entries(prompts) as [key,name]}<option value={key}>{name}</option>{/each}
        </select>
      </label>
      <label>Question
        <select disabled={busy} bind:value={topic} onchange={()=>answer=""}>
          {#each questions as question,i}<option value={i}>{question[0]}</option>{/each}
        </select>
      </label>
    </div>
    <div class="preview"><small>EXACT REQUEST</small><p>{lesson(chosen,topic)}</p></div>
    <p class="fine">Only the question above goes to the model. No quotes, holdings, files or credentials are included. The assistant cannot place trades.</p>
    {/if}
    {#if message||feedback[status.state]}<p class="notice" role="status">{message||feedback[status.state]}</p>{/if}
    {#if connected}
      {#if answer}
        <article aria-live="polite"><small>AI EXPLANATION · {status.models?.[model]} · {effortNames[effort]}</small><p>{answer}</p>
          <p class="fine">Check the explanation against the rule. AI can make mistakes.</p>
        </article>
      {/if}
      <div class="row">
        {#if accountOnly}
          <button class="primary" onclick={()=>box.close()}>{copilot?"Return to Copilot":"Return to paper trading"}</button>
        {:else if busy && controller}
          <button class="primary" onclick={()=>controller?.abort()}>Stop request</button>
        {:else}
          <button class="primary" disabled={busy} onclick={ask}>Ask ChatGPT ↗</button>
        {/if}
        <button disabled={busy} onclick={()=>refresh("disconnect")}>Sign out</button>
      </div>
    {:else if pending}
      <p role="status">Finish authorization in your browser, then return here.</p>
      <div class="row">
        {#if retryLink}<a href={retryLink} rel="noreferrer" target="_blank">Reopen sign-in ↗</a>{/if}
        <button disabled={busy} onclick={()=>refresh("disconnect")}>Cancel sign-in</button>
      </div>
    {:else if status.state!=="offline" && status.state!=="unavailable"}
      <p class="fine">The local connector verifies identity and plan permissions. It remembers this device and a pseudonymous registration. Tokens stay in memory for up to an hour. Reloading requires sign-in again.</p>
      <button class="signin" data-oai-siwc-button disabled={busy} onclick={()=>connect(!status.registered)}>Continue with ChatGPT</button>
      {#if status.registered}
        <div class="row">
          <button disabled={busy} onclick={()=>connect(true)}>Use a different account</button>
          <button disabled={busy} onclick={()=>refresh("forget")} title="Sign out all local tabs and remove this computer’s saved account registration">Forget on this device</button>
        </div>
      {/if}
    {:else if status.state==="unavailable"}
      <button class="primary" disabled={busy} onclick={()=>refresh()}>Check connector</button>
    {/if}
  </div>
</dialog>

<style>
  .settings{padding:16px;border:1px solid var(--color-border-default);border-radius:9px;background:var(--color-surface-1);display:grid;gap:10px;}
  .settings h2{font-size:15px;}
  button,select{color:var(--color-text-secondary);background:transparent;font:500 13px var(--font-sans);border:0;border-radius:6px;cursor:pointer;padding:7px 10px;}
  button:hover{color:var(--color-text-primary);background:var(--color-surface-2);}
  button:disabled{opacity:.6;cursor:wait;}
  .launch,.primary{display:flex;gap:7px;align-items:center;justify-content:center;background:var(--color-brand-primary-soft);color:var(--color-brand-primary);font-size:12px;}
  .launch{border:1px solid color-mix(in srgb,var(--color-brand-primary) 24%,transparent);}
  .launch:hover,.primary:hover{color:var(--color-brand-primary);background:color-mix(in srgb,var(--color-brand-primary) 18%,transparent);}
  dialog{background:var(--color-surface-1);color:var(--color-text-primary);border:1px solid var(--color-border-strong);padding:0;border-radius:14px;width:min(94vw,540px);max-height:90dvh;box-shadow:0 24px 84px #0006;}
  dialog::backdrop{background:#02030aaa;backdrop-filter:blur(5px);}
  header,.row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
  header{padding:19px 22px 15px;border-bottom:1px solid var(--color-border-default);background:linear-gradient(120deg,var(--color-brand-primary-soft),transparent);}
  h2,p{margin:0;}
  h2{font:600 21px var(--font-sans);letter-spacing:-.03em;}
  .content{padding:18px 22px 22px;display:grid;gap:15px;font-size:13px;}
  small{display:block;color:var(--color-brand-primary);font:500 10px var(--font-mono);letter-spacing:.08em;margin-bottom:7px;}
  .x{font-size:23px;padding:3px 9px;}
  p{color:var(--color-text-secondary);font:400 13px/1.5 var(--font-sans);}
  .fine{color:var(--color-text-tertiary);font-size:12px;}
  .notice{color:var(--color-warning);}
  .fields{display:grid;gap:12px;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);}
  label{display:grid;gap:6px;font-weight:500;min-width:0;}
  select,.preview,article{min-width:0;background:var(--color-surface-solid);border:1px solid var(--color-border-default);border-radius:7px;padding:12px;}
  select{width:100%;padding:8px;color:var(--color-text-primary);}
  .primary,.signin{min-height:40px;padding-inline:18px;}
  .signin{font:500 15px var(--font-sans);background:#fff;color:#101010;border-radius:24px;border:1px solid #bcbcbc;}
  .signin:hover{background:#eee;color:#101010;}
  a{color:var(--color-brand-primary);text-decoration:none;}
  article p{overflow-wrap:anywhere;white-space:pre-line;}
  article .fine{margin-top:8px;}
  @media(max-width:460px){.fields{grid-template-columns:1fr;}.content{padding:14px;gap:12px;}header{padding:14px;}}
</style>
