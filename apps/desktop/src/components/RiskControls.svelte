<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import { onMount, untrack } from "svelte";
  import { tabNonce } from "$lib/localTab";
  import { stamp } from "$lib/markets";
  import { dollars, paperErrors, type PaperAccount } from "$lib/paper";
  import { encodeRisk, entryRiskBlock, riskRefresh, validRiskAccount, validRiskLimits, type PaperRisk, type PaperRiskLimits } from "$lib/paperRisk";

  let { onchange, observed = null }: { onchange?: (account: PaperAccount) => void; observed?: PaperAccount | null } = $props();
  let account = $state.raw<(PaperAccount & { risk: PaperRisk }) | null>(null);
  let request = $state("");
  let message = $state("");
  let failure = $state("");
  let review = $state(false);
  let entry = $state<number>(), cost = $state<number>(), slots = $state<number>();
  let loss = $state<number>(), drawdown = $state<number>();
  const lifetime = new AbortController();
  const risk = $derived(account?.risk);
  const limits = $derived(risk?.limits);
  const cents = (amount: number | undefined) => {
    if (amount === undefined) return -1;
    const n = Math.round(amount * 100);
    return Math.abs(amount * 100 - n) < 1e-7 ? n : -1;
  };
  const draft = $derived<PaperRiskLimits>({
    maxEntryCents: cents(entry), maxCostCents: cents(cost), maxPositions: slots ?? 0,
    dailyLossCents: cents(loss), maxDrawdownCents: cents(drawdown), halted: limits?.halted ?? false
  });
  const valid = $derived(validRiskLimits(draft));
  const dirty = $derived(!!limits && (!valid || encodeRisk(limits) !== encodeRisk(draft)));
  function allowance(l?: PaperRiskLimits) {
    if (!risk || !account || !l) return {room: 0, reason: ""};
    // A tradable order needs at least a cent of principal and a cent of fee.
    const reason = entryRiskBlock({...risk, blocked:"", limits:l}, 2, account.positions.length) ||
      (account.cashCents < 2 ? "Insufficient paper cash." : "");
    const room = reason ? 0 : Math.min(l.maxEntryCents, l.maxCostCents - risk.openCostCents, account.cashCents);
    return {room, reason};
  }
  const active = $derived(allowance(limits));
  const proposed = $derived(allowance(valid ? draft : undefined));
  const meters = $derived(risk && limits ? [
    {name:"Open cost", value:risk.openCostCents, limit:limits.maxCostCents, label:"Includes entry fees"},
    {name:"Daily loss", value:Math.max(0, -risk.todayCents), limit:limits.dailyLossCents, label:"Resets at 00:00 UTC"},
    {name:"Drawdown", value:risk.drawdownCents, limit:limits.maxDrawdownCents, label:"From peak realized P&L"}
  ] : []);
  const format = (value: number) => value ? dollars(value) : "Off";

  function restore(l: PaperRiskLimits) {
    review = false;
    entry = l.maxEntryCents / 100;
    cost = l.maxCostCents / 100;
    slots = l.maxPositions;
    loss = l.dailyLossCents / 100;
    drawdown = l.maxDrawdownCents / 100;
  }

  function receive(incoming: PaperAccount) {
    const update = riskRefresh(account, incoming, dirty);
    if (update === "ignore") return;
    if (update === "invalid" || !validRiskAccount(incoming)) {
      failure = paperErrors.integrity;
      return;
    }
    account = incoming;
    message = "";
    if (update === "apply") restore(incoming.risk.limits);
    if (update === "review") review = true;
  }

  $effect(() => {
    const incoming = observed;
    if (incoming && !request && !failure) untrack(() => receive(incoming));
  });
  $effect(() => { if (!dirty) review = false; });

  async function sync(next?: PaperRiskLimits) {
    const toggle = next && next.halted !== limits?.halted;
    if (request || (next && (!account || failure || (!toggle && review)))) return;
    request = next ? "risk" : "status";
    const preserve = toggle && dirty;
    message = "";
    try {
      const headers: Record<string, string> = {"X-Prismatik-Tab":tabNonce()};
      if (next && account) {
        headers["X-Prismatik-Book"] = account.root;
        headers["X-Prismatik-Risk"] = encodeRisk(next);
      }
      const response = await terminalFetch("/__paper/" + request, {
        method: "POST", headers, credentials: "omit", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(13_000)])
      });
      if (!response.headers.get("content-type")?.includes("application/json")) throw new Error();
      const result = await response.json();
      if (!response.ok || result?.error) throw new Error(result?.error);
      if (!validRiskAccount(result) || (next && encodeRisk(result.risk.limits) !== encodeRisk(next))) throw new Error();
      if (lifetime.signal.aborted) return;
      failure = "";
      if (next) {
        account = result;
        if (!preserve) restore(result.risk.limits);
        message = toggle ? (next.halted ? "New entries paused." : "Manual pause lifted.") : "Account limits saved.";
        if (preserve) message += " Draft limits remain unsaved.";
        if (!observed || riskRefresh(result, observed, false) !== "apply") onchange?.(result);
      } else receive(result);
    } catch (e) {
      if (lifetime.signal.aborted) return;
      const code = e instanceof Error ? e.message : "";
      failure = Object.hasOwn(paperErrors,code) ? paperErrors[code] :
        next ? "Save outcome unknown. Refresh to verify the active limits." : "Could not verify account limits. Check the local paper engine.";
    } finally { request = ""; }
  }

  onMount(() => {
    if (!observed) void sync();
    const resume = () => { if (!document.hidden && !failure) void sync(); };
    // Pausing the market sweep must not freeze account protection.
    const timer = setInterval(() => { if (!observed) resume(); }, 15_000);
    document.addEventListener("visibilitychange", resume);
    return () => { lifetime.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", resume); };
  });
</script>

<section class="risk" aria-label="Paper account risk controls">
  <header>
    <div class="name">
      <h1>Risk controls</h1>
      <span class="scope">Paper account · All instruments</span>
    </div>
    <div class="actions">
      <button disabled={!!request} onclick={() => sync()} title="Verify active limits and keep draft edits">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 8a6.5 6.5 0 1 0 .3 4M16 3v5h-5"/></svg>
        {request === "status" ? "Checking…" : "Refresh"}
      </button>
      {#if limits && !failure}
        <button class="toggle" class:paused={limits.halted} disabled={!!request}
          onclick={() => limits && sync({...limits, halted:!limits.halted})}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d={limits.halted ? "M6 3l10 7-10 7Z" : "M7 4v12M13 4v12"}/></svg>
          {limits.halted ? "Lift pause" : "Pause entries"}
        </button>
      {/if}
    </div>
  </header>
  {#if failure}
    <p class="box failure" role="alert">{failure}</p>
  {:else if account && risk && limits}
    <div class="box summary" class:halted={!!active.reason}>
      <div class="status">
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <path d="M20 3 34 9v10q0 11-14 18Q6 30 6 19V9Z" />
          <path d={active.reason ? "M17 15v10M23 15v10" : "m13 20 5 5 9-10"}/>
        </svg>
        <div>
          <strong>{limits.halted ? "Entries paused" : active.reason ? "Entry limit reached" : "Entries enabled"}</strong>
          <p>{active.reason || "Each order still requires approval."} Exits stay available.</p>
        </div>
      </div>
      <div><small>Available per entry</small><b>{dollars(active.room)}</b></div>
      <div><small>Today · realized</small><b class:negative={risk.todayCents < 0}>{dollars(risk.todayCents)}</b></div>
      <div><small>Peak realized P&amp;L</small><b>{dollars(risk.peakCents)}</b></div>
    </div>
    <div class="main">
      <article class="box monitor">
        <div class="heading"><h2>Active limits</h2><span>{stamp(risk.asOf).slice(0,10)} UTC</span></div>
        <section class="meter">
          <div class="heading"><strong>Open positions</strong><b>{account.positions.length} <span>/ {limits.maxPositions}</span></b></div>
          <div class="slots" class:full={account.positions.length >= limits.maxPositions} aria-hidden="true">
            {#each Array(Math.max(limits.maxPositions, account.positions.length)) as _, i}
              <i class:used={i < account.positions.length}></i>
            {/each}
          </div>
          <small>{account.positions.map(p => p.symbol).join(" · ") || "No open positions"}</small>
        </section>
        {#each meters as item}
          <section class="meter" class:full={!!item.limit && item.value >= item.limit}>
            <div class="heading"><strong>{item.name}</strong><b>{dollars(item.value)} <span>/ {format(item.limit)}</span></b></div>
            <div class="track" class:disabled={!item.limit} aria-hidden="true">
              <i style:width={(item.limit ? Math.min(100, item.value / item.limit * 100) : 0) + "%"}></i>
            </div>
            <small>{item.label}</small>
          </section>
        {/each}
        <p>Loss and drawdown use completed exits after fees. Open price changes are excluded. Editing limits preserves the realized peak.</p>
      </article>

      <form class="box" onsubmit={event => {event.preventDefault(); if (valid && dirty && !review) void sync(draft);}}>
        <div class="heading"><h2>Account limits</h2><span>{dirty ? "Unsaved changes" : "USD"}</span></div>
        {#if review && dirty}
          <div class="conflict">
            <p role="alert">The account changed while you were editing. Compare your draft with the active limits before saving.</p>
            <small>Entry {dollars(limits.maxEntryCents)} · Open cost {dollars(limits.maxCostCents)} · {limits.maxPositions} positions · Daily loss {format(limits.dailyLossCents)} · Drawdown {format(limits.maxDrawdownCents)}</small>
            <button type="button" disabled={!!request} onclick={() => review = false}>Keep draft</button>
          </div>
        {/if}
        <fieldset disabled={!!request}>
          <label>Entry budget cap ($)
            <input type="number" required step="0.01" min="0.01" max="10000" bind:value={entry}/>
            <small>Up to $10,000 per entry</small>
          </label>
          <label>Open cost cap ($)
            <input type="number" required step="0.01" min="0.01" max="110000" bind:value={cost}/>
            <small>Includes the full new budget</small>
          </label>
          <label>Position limit
            <input type="number" required step="1" min="1" max="11" bind:value={slots}/>
            <small>1 to 11 instruments</small>
          </label>
          <label>Daily loss limit ($)
            <input type="number" required step="0.01" min="0" max="100000" bind:value={loss}/>
            <small>0 turns this limit off</small>
          </label>
          <label>Drawdown limit ($)
            <input type="number" required step="0.01" min="0" max="100000" bind:value={drawdown}/>
            <small>0 turns this limit off</small>
          </label>
          <div class="preview" class:full={valid && !!proposed.reason}>
            <small>{dirty ? "Entry room after saving" : "Remaining open cost"}</small>
            <b>{dirty ? valid ? dollars(proposed.room) : "—" : dollars(Math.max(0, limits.maxCostCents - risk.openCostCents))}</b>
            <small>{dirty ? proposed.reason || (valid ? "Per entry, including fees" : "Check draft limits") : "Across all instruments"}</small>
          </div>
        </fieldset>
        <p>{valid ? "Applies to the trading desk and scanner. The stricter limit wins. Saving cancels pending reviews across tabs." :
          "Enter valid amounts to the cent. Loss and drawdown limits can be up to $100,000 each."}</p>
        <div class="heading footer">
          <small role="status">{message || (limits.halted ? "Saving keeps the manual pause active." : "")}</small>
          <div class="actions">
            <button type="button" disabled={!dirty || !!request} onclick={() => limits && restore(limits)}>Reset draft</button>
            <button class="apply" disabled={!valid || !dirty || review || !!request}>{request === "risk" ? "Saving…" : "Save limits"}</button>
          </div>
        </div>
      </form>
    </div>
    <details class="box">
      <summary>Verified ledger · {risk.changes} {risk.changes === 1 ? "change" : "changes"} {risk.updatedAt ? "· " + stamp(risk.updatedAt) : "· Original limits"}</summary>
      <p>Changes are stored locally alongside paper decisions. The ledger root covers both.</p>
      <code>{account.root}</code>
    </details>
  {:else}
    <p class="box failure" role="status">Verifying the paper ledger…</p>
  {/if}
</section>

<style>
  .risk{--line:1px solid var(--color-border-default);--muted:var(--color-text-tertiary);--ink:var(--color-brand-primary);display:grid;grid-template-columns:minmax(0,1fr);gap:10px;font:13px var(--font-sans);min-width:0;padding-bottom:10px}
  .box{background:var(--color-surface-1);border:var(--line);border-radius:10px;min-width:0}
  header,.heading,.name,.actions,.status,button{display:flex;align-items:center;gap:10px}
  header,.heading{justify-content:space-between;flex-wrap:wrap}
  header{padding:4px 2px}
  .name{flex-wrap:wrap;gap:4px 14px}
  h1,h2,p{margin:0}
  h1,h2{font-weight:600;letter-spacing:-.03em}
  h1{font-size:clamp(19px,1.65vw,26px)}
  h2{font-size:16px}
  span,small{font-size:12px;color:var(--muted)}
  small{line-height:1.42}
  p{font-size:12px;line-height:1.5;color:var(--color-text-secondary)}
  .actions,button{gap:7px}
  button,input{background:var(--color-surface-1);color:var(--color-text-primary);border:var(--line);border-radius:6px;min-height:34px;min-width:0;padding:0 12px}
  button{font:500 12px var(--font-sans);cursor:pointer;white-space:nowrap}
  button:hover:enabled,input:hover{border-color:currentColor}
  button:disabled{opacity:.5;cursor:default}
  svg{fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;width:16px;height:16px;flex-shrink:0}
  .toggle,.negative,.halted .status,.failure[role=alert]{color:var(--color-down)}
  .toggle,.apply{border-color:color-mix(in srgb,currentColor 36%,transparent);background:color-mix(in srgb,currentColor 8%,transparent)}
  .toggle.paused,.apply,.status{color:var(--ink)}
  .summary{display:grid;grid-template-columns:minmax(225px,1.7fr) repeat(3,minmax(0,1fr));gap:16px 0;padding:20px 0;background:linear-gradient(110deg,var(--color-brand-primary-soft),transparent 42%),var(--color-surface-1)}
  .summary>div{padding:0 clamp(12px,1.65vw,26px);display:grid;gap:5px;align-content:center}
  .summary>div+div{border-left:var(--line)}
  .summary>.status{display:flex;gap:14px}
  .status svg{width:36px;height:36px}
  .status strong{font-size:17px;letter-spacing:-.025em}
  .status p{margin-top:3px}
  b,input,code{font:500 13px var(--font-mono);overflow-wrap:anywhere;letter-spacing:-.025em}
  .summary b{font-size:clamp(16px,1.45vw,23px);letter-spacing:-.045em}
  .main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.12fr);gap:10px}
  article,form{display:flex;flex-direction:column;gap:20px;justify-content:space-between;padding:clamp(14px,1.55vw,24px)}
  .meter{display:grid;gap:6px}
  strong{font-weight:550}
  .slots,.track{height:7px;display:flex;gap:4px}
  .slots i,.track{background:var(--color-surface-2);border-radius:2px}
  .slots i{flex:1}
  .track i,.slots .used{background:var(--ink);border-radius:2px}
  .track.disabled{background:repeating-linear-gradient(120deg,var(--color-surface-2) 0 5px,transparent 5px 8px)}
  .full{--ink:var(--color-down)}
  fieldset{border:0;padding:0;margin:0;min-width:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
  label{display:grid;gap:6px;font-weight:500;align-content:start}
  label small{font-weight:400}
  .preview{display:grid;align-content:center;gap:4px;padding:8px 12px;border-radius:7px;background:color-mix(in srgb,var(--ink) 6%,transparent);border:1px solid color-mix(in srgb,var(--ink) 20%,transparent)}
  .preview b{color:var(--ink);font-size:16px}
  .conflict{display:grid;gap:8px;justify-items:start;padding:12px;border-radius:7px;background:var(--color-brand-primary-soft)}
  input{width:100%;background:var(--color-surface-0);height:38px;font-size:15px}
  input:invalid{border-color:var(--color-down)}
  .footer{border-top:var(--line);padding-top:15px}
  .footer small{color:var(--ink);flex:1 1 128px}
  details,.failure{padding:14px 18px}
  summary{cursor:pointer;font-size:12px;color:var(--color-text-secondary)}
  details p{margin:10px 0 3px}
  code{font-size:11px;color:var(--muted)}
  @media(max-width:980px){
    .summary{grid-template-columns:repeat(3,minmax(0,1fr))}
    .summary>.status{grid-column:1/-1}
    .summary>div:nth-child(2){border:0}
    .main{grid-template-columns:minmax(0,1fr)}
    .monitor{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
    .monitor>.heading,.monitor>p{grid-column:1/-1}
  }
  @media(max-width:550px){
    .summary{grid-template-columns:1fr 1fr}
    .summary>div:last-child{border-left:0;grid-column:1/-1}
    .monitor{display:flex}
    .actions{gap:5px}
    button{padding:0 9px}
    fieldset{gap:12px}
    label small{font-size:11px}
    .heading{gap:6px}
  }
</style>
