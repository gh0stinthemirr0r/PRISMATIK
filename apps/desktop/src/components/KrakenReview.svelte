<script lang="ts">
  import { stamp } from "$lib/markets";
  import { reviewAllowed, reviewLabel, reviewState, type KrakenAction, type KrakenStatus } from "$lib/krakenReview";
  let { status, now, busy, refresh, apply }: {
    status: KrakenStatus | null; now: number; busy: boolean;
    refresh: () => void; apply: (action: KrakenAction, confirmed: boolean) => void;
  } = $props();
  const id = $props.id();
  const local = new Intl.DateTimeFormat(undefined, {
    year:"numeric", month:"short", day:"numeric", hour:"numeric", minute:"2-digit", timeZoneName:"short",
  });
  const phase = $derived(status && reviewState(status, now));
  const timed = $derived(!!status && reviewAllowed(status, "approved-24h", now));
  const standing = $derived(!!status && reviewAllowed(status, "approved-standing", now));
  const revocable = $derived(!!status && reviewAllowed(status, "revoke", now));
  let duration = $state<"approved-24h" | "approved-standing">("approved-24h");
  let confirmed = $state(false);
  let extend = $state(false);
  let revoke = $state(false);
  const choice = $derived(timed ? duration : "approved-standing");
  function reset() {
    confirmed = false;
    extend = false;
    revoke = false;
    duration = "approved-24h";
  }
  // Crossing an expiry must invalidate consent for the previous duration.
  $effect(() => { void phase; reset(); });
  function approve() {
    if (!confirmed || busy || !status || !reviewAllowed(status, choice, Date.now())) return;
    apply(choice, confirmed);
    reset();
  }
</script>

<section aria-labelledby={id}>
  <header>
    <div>
      <small>Kraken · Local permission</small>
      <h3 id={id}>{status ? reviewLabel(status, now) : busy ? "Checking setup…" : "Status unavailable"}</h3>
    </div>
    <button type="button" disabled={busy} onclick={refresh}>Recheck</button>
  </header>
  {#if status}
    {#if status.from && !status.standing}
      {@const start = phase === "early"}
      {@const at = start ? status.from : status.until}
      <p class="date">{start ? "Starts" : phase === "expired" ? "Expired" : "Expires"}
        <time datetime={new Date(at).toISOString()} title={stamp(at)}>{local.format(at)}</time> · local time
      </p>
    {/if}
    {#if !status.built}
      <p class="warning">The local market reader is missing. Install the desktop connector before validating.</p>
    {/if}
    {#if phase === "invalid" || phase === "early"}
      <p>Review the source policy with your operator, then recheck its status. The app cannot replace it here.</p>
    {:else if phase === "configured"}
      {#if !status.store}<p class="warning">Configure an absolute local observation directory in PRISMATIK_MARKET_STORE.</p>{/if}
      <p>{status.standing ? "This approval stays active across restarts until you revoke it here." :
        status.managed ? "This approval ends automatically. It will never renew itself." :
        "Your operator manages this policy outside the app. Only the operator can change it."}
        The switch pauses requests without changing permission.</p>
    {/if}
    {#if revoke && revocable}
      <div class="confirm">
        <b>Revoke local Kraken access?</b>
        <p>This stops the crypto feed and withdraws the local permission. Restoring access requires a new review.</p>
        <div class="actions">
          <button disabled={busy} onclick={reset}>Cancel</button>
          <button disabled={busy} class="danger" onclick={() => { apply("revoke", true); reset(); }}>Confirm revocation</button>
        </div>
      </div>
    {:else if timed || (extend && standing)}
      <div class="confirm">
        <b>Public USD spot data</b>
        <p>Read available pairs, quotes and candles. Retain only request metadata, timestamps and digests locally. No redistribution, account access or orders.</p>
        {#if timed}
          <div role="group" aria-label="Kraken permission duration" class="choices">
            <button aria-pressed={duration === "approved-24h"} disabled={busy} onclick={() => { duration = "approved-24h"; confirmed = false; }}>24 hours</button>
            <button aria-pressed={duration === "approved-standing"} disabled={busy} onclick={() => { duration = "approved-standing"; confirmed = false; }}>Until revoked</button>
          </div>
        {/if}
        <p>{choice === "approved-standing"
          ? "Standing access is optional. It survives restarts until you revoke it in Feeds."
          : "Access ends after 24 hours. A new review is required to continue."}</p>
        <label>
          <input type="checkbox" disabled={busy} bind:checked={confirmed}/>
          <span>I’ve reviewed Kraken’s terms and have the right to authorize this local use {choice === "approved-standing" ? "until revoked" : "for 24 hours"}.</span>
        </label>
        <div class="actions">
          {#if extend}<button disabled={busy} onclick={reset}>Cancel</button>{/if}
          <button class="approve" disabled={busy || !confirmed} onclick={approve}>
            {choice === "approved-standing" ? "Approve until revoked" : "Approve for 24 hours"}
          </button>
        </div>
        <p class="fine">Approval records your review on this device. A read-only price check follows if the connector is available. Your saved switch controls further updates.</p>
      </div>
    {/if}
    {#if !revoke && !extend && revocable}
      <div class="actions">
        {#if standing && !timed}<button disabled={busy} onclick={() => { reset(); extend = true; }}>Change to standing access</button>{/if}
        <button disabled={busy} class="danger" onclick={() => { reset(); revoke = true; }}>Revoke permission</button>
      </div>
    {/if}
  {:else if !busy}
    <p>Check the local connector before you change permission.</p>
  {/if}
</section>

<style>
  section {
    padding:15px; display:grid; gap:10px; border:1px solid transparent; border-radius:9px;
    background:radial-gradient(ellipse 72% 100px at 0 0,color-mix(in srgb,var(--light-split) calc(15% * var(--light-power)),transparent),transparent) padding-box,
      linear-gradient(var(--color-surface-solid),var(--color-surface-solid)) padding-box,var(--light-rim) border-box;
  }
  header,.actions,.choices { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
  header {justify-content:space-between;}
  small { color:var(--color-chart-secondary); font:500 10.5px var(--font-mono); letter-spacing:.065em; text-transform:uppercase; }
  h3 { margin:4px 0 0; font-size:16px; line-height:1.3; letter-spacing:-.018em; }
  p { margin:0; color:var(--color-text-secondary); line-height:1.45; font-size:12.5px; }
  .date,.fine { font-size:11.5px; }
  .date time { font:500 12px var(--font-mono); color:var(--color-text-primary); }
  .warning { color:var(--color-warning); }
  .confirm { display:grid; gap:9px; padding-top:11px; border-top:1px solid var(--color-border-default); }
  .confirm b {font-weight:600;}
  button { color:var(--color-text-primary); cursor:pointer; min-height:34px; padding:6px 11px; border-radius:6px;
    border:1px solid var(--color-border-strong); background:var(--color-surface-1); font:500 12px var(--font-sans); }
  button:enabled:hover {border-color:var(--color-brand-primary);}
  button:disabled { opacity:.62; cursor:default; }
  .choices button {flex:1;white-space:nowrap;}
  .choices [aria-pressed="true"] { background:var(--color-brand-primary-soft); border-color:var(--color-brand-primary); }
  label { display:flex; align-items:flex-start; gap:9px; font-weight:500; cursor:pointer; }
  input { margin:2px 0; width:17px; height:17px; flex:none; accent-color:var(--color-brand-primary); }
  .danger { color:var(--color-down); }
  .approve { color:var(--color-surface-solid); background:var(--color-brand-primary); font-weight:600; border-color:transparent; }
  @media (max-width:450px) {
    section {padding:11px;}
    button {min-height:39px;}
    .actions button {flex:1;}
  }
</style>
