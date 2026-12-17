<script lang="ts">
  import { stamp, utc, type Snapshot } from "$lib/markets";
  import { monitorRules, type RulePosition, type StrategyResult } from "$lib/strategy";

  type Rule = StrategyResult["id"];
  let { data, now, selected = $bindable<Rule>("trend") }: {
    data: Snapshot; now: number; selected?: Rule;
  } = $props();
  let position = $state<RulePosition>("flat");
  const report = $derived(monitorRules(data, now, position));
  const colors: Record<Rule, string> = {
    hold: "var(--color-text-secondary)",
    trend: "var(--color-chart-secondary)",
    breakout: "var(--color-brand-primary)",
    reversion: "var(--color-warning)",
  };
  const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 9 });
  function price(n: number) {
    if (n !== 0 && (Math.abs(n) < 1e-6 || Math.abs(n) >= 1e10)) return n.toExponential(5);
    return number.format(n);
  }
</script>

<section aria-label="Hypothetical rule monitor">
  <header>
    <h2>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M1 11h4l3-8 4 14 3-8 1 2h3" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
      </svg>
      Rule monitor
    </h2>
    {#if report.closeAt !== null && report.observedAt !== null}
      <small>
        Bar end {stamp(report.closeAt)}
        <span title={stamp(report.observedAt)}>Observed {utc(report.observedAt)} UTC</span>
      </small>
    {/if}
    <div class="scenario">
      <span>Hypothetical position</span>
      <div role="group" aria-label="Hypothetical starting position">
        <button aria-pressed={position === "flat"} onclick={() => position = "flat"}>Flat</button>
        <button aria-pressed={position === "long"} onclick={() => position = "long"}>Long</button>
      </div>
    </div>
  </header>
  {#if report.status === "ready"}
    <div class="rules" role="group" aria-label="Select a rule for comparison">
      {#each report.rows as row (row.id)}
        <button aria-pressed={selected === row.id} style:--ink={colors[row.id]}
          onclick={() => selected = row.id}>
          <span class="title">
            <b>{row.name}</b>
            <span class="state" class:changed={row.state !== position}>{position} → {row.state}</span>
          </span>
          <span class="values">
            <span title={String(row.value)}>{row.metric} <strong>{price(row.value)}</strong></span>
            {#if row.threshold !== null}
              <span title={String(row.threshold)}>Threshold <strong>{price(row.threshold)}</strong></span>
            {/if}
          </span>
          <span class="test">
            {#if row.comparison === "always"}
              Long for every eligible window
            {:else}
              Long if {row.metric} {row.comparison === ">=" ? "≥" : row.comparison} {row.reference}
            {/if}
          </span>
        </button>
      {/each}
    </div>
    <p class="note">Scenario at the latest completed bar. The simulation below always excludes the newest bar. No account access or orders.</p>
  {:else}
    <p role="status"><b>Conditions unavailable</b> {report.reason}</p>
  {/if}
</section>

<style>
  section {
    container-type: inline-size;
    --edge: 1px solid var(--color-border-default);
    --pad: clamp(13px, 1.4vw, 24px);
    padding-block: 11px;
    border-bottom: 1px solid var(--color-border-strong);
    color: var(--color-text-primary);
    background: var(--color-surface-solid);
    font-size: 12px;
  }
  header, h2, .title, .scenario, .scenario div, .values, small {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  header, p { padding-inline: var(--pad); }
  header { gap: 6px 16px; flex-wrap: wrap; margin-bottom: 10px; }
  h2 { margin: 0; font-size: 16px; letter-spacing: -.025em; font-weight: 600; }
  svg { color: var(--color-chart-secondary); }
  small { flex-wrap: wrap; gap: 3px 14px; font: 500 11px var(--font-mono); color: var(--color-text-secondary); }
  small span, .test, p { color: var(--color-text-tertiary); }
  .scenario { margin-left: auto; gap: 10px; color: var(--color-text-secondary); }
  .scenario div { padding: 2px; gap: 2px; border: var(--edge); background: var(--color-surface-1); border-radius: 6px; }
  button { border: 0; background: transparent; color: inherit; cursor: pointer; font: 500 12px var(--font-sans); }
  button:hover { background: var(--color-surface-2); }
  .scenario button { border-radius: 4px; padding: 4px 10px; }
  .scenario button[aria-pressed=true] { color: var(--color-brand-primary); background: var(--color-brand-primary-soft); }
  .rules { display: grid; grid-template-columns: .9fr 1fr 1fr 1fr; border-top: var(--edge); }
  .rules button {
    display: grid;
    align-content: start;
    gap: 6px;
    min-width: 0;
    padding: 10px var(--pad);
    text-align: left;
    border-bottom: var(--edge);
  }
  .rules button + button { border-left: var(--edge); }
  .rules button:focus-visible { outline-offset: -3px; }
  .rules button[aria-pressed=true] {
    background: color-mix(in srgb, var(--ink) 6%, transparent);
    box-shadow: inset 0 2px 0 var(--ink);
  }
  .title, .values { justify-content: space-between; flex-wrap: wrap; gap: 3px 7px; }
  .title b { font-size: 13px; font-weight: 600; }
  .state { font: 500 11px var(--font-mono); text-transform: uppercase; color: var(--color-text-secondary); }
  .state.changed { color: var(--ink); }
  .values { color: var(--color-text-secondary); font-size: 11px; }
  .values strong { color: var(--color-text-primary); font: 500 12px var(--font-mono); margin-left: 3px; }
  .test { font-size: 11px; font-weight: 400; }
  p { margin: 0; line-height: 1.4; }
  p b { margin-right: 6px; color: var(--color-warning); font-weight: 500; }
  .note { padding-top: 8px; font-size: 11px; }
  @container (max-width: 960px) {
    .rules { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .rules button:nth-child(3) { border-left: none; }
  }
  @container (max-width: 740px) {
    .scenario { margin-left: 0; }
    small { order: 3; width: 100%; }
    header { justify-content: space-between; }
  }
  @container (max-width: 485px) {
    .rules { grid-template-columns: 1fr; }
    .rules button + button { border-left: none; }
    .rules button { padding-block: 8px; gap: 3px; }
    .rules button[aria-pressed=true] { box-shadow: inset 2px 0 0 var(--ink); }
    .scenario button { padding: 7px 12px; }
  }
</style>
