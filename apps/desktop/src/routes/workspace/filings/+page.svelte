<script lang="ts">
  import { onMount } from "svelte";
  import { invoke, isTauri } from "@tauri-apps/api/core";
  import { EvidenceChip, StaleDataMarker, WorkspaceShell } from "@prismatik/ui";
  import ExperiencesNav from "$lib/ExperiencesNav.svelte";
  import PerspectiveViewer from "$lib/perspective/PerspectiveViewer.svelte";
  import type { PerspectiveRow } from "$lib/perspective/bootstrap";

  type Filing = {
    cik: string;
    issuer: string;
    form: string;
    filedAt: string;
    period: string;
    headline: string;
    valueUsd: number;
    provider: string;
    retrievedAt: string;
  };
  type Insider = {
    cik: string;
    issuer: string;
    insider: string;
    title: string;
    transactionCode: string;
    shares: number;
    price: number;
    filedAt: string;
    provider: string;
    retrievedAt: string;
  };

  let filings = $state<Filing[]>([]);
  let insiders = $state<Insider[]>([]);
  let loadState = $state<"loading" | "browser" | "error" | "ready">("loading");
  let issuerFilter = $state("");

  const ownership = $derived(
    filings
      .filter((row) => row.form.includes("13F"))
      .slice()
      .sort((a, b) => b.valueUsd - a.valueUsd),
  );
  const ownershipRows = $derived<PerspectiveRow[]>(
    ownership.map((row) => ({
      issuer: row.issuer,
      period: row.period,
      form: row.form,
      headline: row.headline,
      value_usd: row.valueUsd,
      provider: row.provider,
      filed_at: row.filedAt,
      cik: row.cik,
    })),
  );
  const filteredInsiders = $derived(
    insiders.filter((row) =>
      issuerFilter ? row.issuer.toLowerCase().includes(issuerFilter.toLowerCase()) : true,
    ),
  );

  async function load() {
    if (!isTauri() && !("__TAURI_INTERNALS__" in window)) {
      loadState = "browser";
      return;
    }
    loadState = "loading";
    try {
      [filings, insiders] = await Promise.all([
        invoke<Filing[]>("get_filing_summaries", { cik: null }),
        invoke<Insider[]>("get_insider_transactions", { cik: null }),
      ]);
      loadState = Array.isArray(filings) && Array.isArray(insiders) ? "ready" : "error";
    } catch {
      loadState = "error";
    }
  }

  onMount(() => { void load(); });
</script>

<svelte:head><title>Filings · PRISMATIK</title></svelte:head>
<WorkspaceShell title="PRISMATIK">
  {#snippet sidebar()}<div class="rail-label">Experiences</div><ExperiencesNav active="filings" />{/snippet}
  {#snippet status()}<EvidenceChip status="uncertain" label="Offline filings" />{/snippet}
  <div class="canvas">
    <header>
      <div>
        <h1>Institutional intelligence</h1>
        <p>Desktop samples of 13F ownership and insider activity.</p>
      </div>
      {#if loadState === "ready"}
        <label>
          Filter insider issuer
          <input type="search" bind:value={issuerFilter} placeholder="Apple" />
        </label>
      {/if}
    </header>
    {#if loadState === "loading"}
      <p role="status">Loading filing samples…</p>
    {:else if loadState !== "ready"}
      <article class="notice">
        {#if loadState === "browser"}
          <h2>Filing samples require the desktop app</h2>
          <p>The browser has no access to the embedded ownership and transaction records.</p>
          <a href="/workspace/integrations">Review filing sources →</a>
        {:else}
          <p role="alert">The desktop app could not load the filing samples.</p>
          <button type="button" onclick={load}>Retry</button>
        {/if}
      </article>
    {:else}
      <section>
        <div class="section-head">
          <h2>13F ownership</h2>
          <span>{ownershipRows.length} records</span>
        </div>
        <PerspectiveViewer rows={ownershipRows} height={360} title="13F ownership" />
      </section>

      <section>
        <h2>Insider activity</h2>
        <div class="table insider">
          <div class="tr th"><span>Issuer</span><span>Insider</span><span>Code</span><span>Shares @ price</span><span>Filed</span><span>Evidence</span></div>
          {#each filteredInsiders as row}
            <div class="tr">
              <strong>{row.issuer}</strong>
              <span>{row.insider} · {row.title}</span>
              <span>{row.transactionCode}</span>
              <span class="number">{row.shares.toLocaleString()} @ ${row.price.toFixed(2)}</span>
              <span>{row.filedAt}</span>
              <div class="meta"><EvidenceChip status="confirmed" label={row.provider}/><StaleDataMarker eventTime={row.retrievedAt} maxAge={86_400_000}/></div>
            </div>
          {:else}
            <p role="status">{issuerFilter ? "No matching issuers. Try a different filter." : "No insider activity in this sample."}</p>
          {/each}
        </div>
      </section>
    {/if}
  </div>
</WorkspaceShell>

<style>
  .rail-label,h2{color:var(--color-text-tertiary);font-size:var(--font-size-xs);letter-spacing:.06em;text-transform:uppercase}
  .rail-label{margin:0 0 var(--space-3)}
  .canvas{padding:var(--space-5) var(--space-6)}
  header{display:flex;justify-content:space-between;gap:var(--space-4);align-items:end;margin-bottom:var(--space-6)}
  h1{margin:0;font-size:var(--font-size-2xl)}
  header p{color:var(--color-text-secondary);font-size:var(--font-size-sm)}
  label{display:grid;gap:var(--space-1);font-size:var(--font-size-xs);color:var(--color-text-tertiary)}
  input{padding:var(--space-2) var(--space-3);border:1px solid var(--color-border-default);background:var(--color-surface-1);color:var(--color-text-primary)}
  section{margin-top:var(--space-6)}
  .section-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--space-3)}
  .section-head h2{margin:0}
  .table{overflow:auto;border:1px solid var(--color-border-default)}
  .tr{display:grid;grid-template-columns:1.2fr .8fr 1.6fr .8fr .8fr;gap:var(--space-3);align-items:center;padding:var(--space-3);border-bottom:1px solid var(--color-border-default);font-size:var(--font-size-sm)}
  .insider .tr{grid-template-columns:1fr 1.4fr .5fr 1fr .8fr .8fr}
  .th{color:var(--color-text-tertiary);font-size:var(--font-size-xs);text-transform:uppercase;background:var(--color-surface-1)}
  .number{font-family:var(--font-mono)}
  .meta{display:grid;gap:var(--space-1)}
  .section-head span,.table p{font-size:var(--font-size-sm);color:var(--color-text-secondary)}
  .table p{padding-inline:var(--space-3)}
  .notice{display:grid;justify-items:start;gap:var(--space-3);padding:var(--space-5);border:1px solid var(--color-border-default);background:var(--color-surface-1);border-radius:var(--radius-md)}
  .notice h2{margin:0;font-size:var(--font-size-md);text-transform:none;letter-spacing:0;color:var(--color-text-primary)}
  .notice p{margin:0;color:var(--color-text-secondary);font-size:var(--font-size-sm)}
  .notice a,.notice button{color:var(--color-brand-primary)}
  .notice button{cursor:pointer;border:1px solid var(--color-border-strong);background:var(--color-surface-2);padding:var(--space-2) var(--space-4);border-radius:var(--radius-sm)}
  @media(max-width:900px){header{grid-template-columns:1fr;display:grid}.tr{min-width:760px}}
</style>
