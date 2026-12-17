<script lang="ts">
  import type { AssistantStatus } from "$lib/lessons";
  import { effortNames, recommendation, type Effort, type ModelTask } from "$lib/modelChoice";

  let {
    status, model = $bindable(0), effort = $bindable<Effort>("default"), task,
    disabled = false, onchange,
  }: {
    status: AssistantStatus; model?: number; effort?: Effort; task: ModelTask;
    disabled?: boolean; onchange?: () => void;
  } = $props();
  const options = $derived(status.reasoning?.[model]);
  const suggestion = $derived(recommendation(status, task));
  const chosen = $derived(suggestion?.model === model && suggestion.effort === effort);
  function select(index: number, level: Effort) {
    if (disabled || !status.models?.[index]) return;
    model = index;
    effort = level;
    onchange?.();
  }
</script>

{#if status.state === "connected" && status.models?.length}
  <div class="selector">
    <div class="fields">
      <label>ChatGPT model
        <select {disabled} value={model} onchange={e => select(Number(e.currentTarget.value), "default")}>
          {#each status.models as name, index}
            <option value={index}>{name}</option>
          {/each}
        </select>
      </label>
      <label>Reasoning effort
        <select disabled={disabled || !options?.levels.length} value={effort}
          onchange={e => select(model, e.currentTarget.value as Effort)}>
          <option value="default">{options?.preferred ? "Default · " + effortNames[options.preferred] : effortNames.default}</option>
          {#each options?.levels ?? [] as level}
            <option value={level}>{effortNames[level]}</option>
          {/each}
        </select>
      </label>
    </div>
    {#if suggestion}
      <div class="suggestion">
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true">
          <path d="M2 12 8 2l6 10H2Z M5 12l3-5 3 5" stroke-linejoin="round"/>
        </svg>
        <div>
          <b>Suggested · {status.models[suggestion.model]} · {effortNames[suggestion.effort]}</b>
          <span>{suggestion.reason}</span>
        </div>
        {#if !chosen}
          <button type="button" {disabled} onclick={() => select(suggestion.model, suggestion.effort)}>Apply</button>
        {/if}
      </div>
    {/if}
    {#if !options?.levels.length}
      <small>No effort choices reported for this model.</small>
    {:else if effort === "high" || effort === "xhigh" || effort === "max"}
      <small>Higher effort can take longer and use more of your plan.</small>
    {/if}
  </div>
{/if}

<style>
  .selector {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
    container-type: inline-size;
    color: var(--color-text-primary);
    font: 12px/1.4 var(--font-sans);
  }
  .fields { display: grid; grid-template-columns: minmax(0,1.25fr) minmax(0,1fr); gap: 8px; }
  label { display: grid; min-width: 0; gap: 5px; font: 500 11px var(--font-sans); color: var(--color-text-secondary); }
  select, button {
    min-width: 0; background: var(--color-surface-0); color: var(--color-text-primary);
    border: 1px solid var(--color-border-default); border-radius: 6px; cursor: pointer;
    padding: 7px 8px; font: 500 12px var(--font-sans);
  }
  select { width: 100%; min-height: 34px; text-overflow: ellipsis; }
  select:disabled, button:disabled { opacity: .72; cursor: default; }
  select:enabled:hover, button:enabled:hover { border-color: var(--color-brand-primary); }
  .suggestion {
    display: flex; gap: 7px; align-items: center; margin-top: 7px; padding: 7px 8px;
    background: color-mix(in srgb, var(--color-brand-primary) 7%, transparent); border-radius: 6px;
  }
  svg { color: var(--color-chart-secondary); flex-shrink: 0; }
  .suggestion div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  b { font: 500 12px/1.35 var(--font-sans); }
  button { color: var(--color-brand-primary); background: var(--color-surface-1); }
  span, small { display: block; color: var(--color-text-secondary); font: 11px/1.4 var(--font-sans); }
  small { margin-top: 5px; }
  @container (max-width: 290px) {
    .fields { grid-template-columns: minmax(0, 1fr); }
    svg { display: none; }
  }
</style>
