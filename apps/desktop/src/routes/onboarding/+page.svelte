<script lang="ts">
  import { goto } from "$app/navigation";
  import { tick } from "svelte";
  import MarketScene from "../../components/MarketScene.svelte";
  import SetupProgress from "../../components/SetupProgress.svelte";

  const steps = ["Welcome", "Data limits", "Sources"];
  let step = $state(0);
  let suitable = $state(false);
  let heading = $state<HTMLHeadingElement>();

  async function goToStep(next: number) {
    if (next === 2 && !suitable) return;
    step = next;
    await tick();
    heading?.focus();
  }

  function finish(route: "/workspace" | "/workspace/integrations" | "/workspace?market=stocks&setup=alpaca") {
    if (!suitable) return;
    try { localStorage.setItem("first_run_complete", "true"); } catch { /* session only */ }
    void goto(route);
  }
</script>

<svelte:head><title>Welcome · PRISMATIK</title></svelte:head>

{#snippet arrow()}
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10h14m-6-6 6 6-6 6" /></svg>
{/snippet}

<header>
  <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
    <path fill="var(--color-chart-secondary)" d="M2 26 15 3h4L6 26Z"/>
    <path fill="var(--color-brand-primary)" d="m20 5 11 20-5 1-9-16Z"/>
    <path fill="var(--color-chart-accent)" d="m8 26 6-10 3 5h5l3 5Z"/>
  </svg>
  PRISMATIK
  <span>Workspace setup</span>
</header>
<main>
  <div class="visual" aria-hidden="true">
    <div class="scene"><MarketScene /></div>
    <i></i><i></i>
  </div>

  <section aria-labelledby="step-title">
    <SetupProgress labels={steps} {step} />
    {#key step}
      <div class="stage-copy">
        <h1 id="step-title" tabindex="-1" bind:this={heading}>
          {#if step === 0}Set up your market desk.
          {:else if step === 1}Know the limits.
          {:else}Choose your sources.{/if}
        </h1>
        {#if step === 0}
          <p>Track crypto and US stocks in one workspace. Check the source and timing behind each update.</p>
          <div class="features">
            <div>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h5l3-8 4 16 3-8h5" /></svg>
              <span><strong>Crypto spot</strong>Public USD quotes and candles from Kraken</span>
            </div>
            <div>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4v16h18M7 14l5-6 4 3 5-7" /></svg>
              <span><strong>US stocks</strong>IEX prices through an Alpaca paper account</span>
            </div>
          </div>
          <button class="primary" type="button" onclick={() => goToStep(1)}>Get started {@render arrow()}</button>
        {:else if step === 1}
          <p>PRISMATIK is a read-only research tool. It does not provide investment advice or execute trades.</p>
          <p>A quote reflects its source. For example, stock prices from IEX can differ from prices across all US exchanges.</p>
          <label>
            <input type="checkbox" bind:checked={suitable} />
            I understand that market data can be delayed, incomplete, or wrong.
          </label>
          <button class="primary" type="button" disabled={!suitable} onclick={() => goToStep(2)}>
            Continue {@render arrow()}
          </button>
        {:else}
          <p>Connect US stocks with Alpaca paper keys, compare coverage, or open the crypto desk now. You can change feeds in Integrations.</p>
          <div class="choices">
            <button class="primary" type="button" onclick={() => finish("/workspace?market=stocks&setup=alpaca")}>
              Set up Alpaca IEX {@render arrow()}
            </button>
            <button type="button" onclick={() => finish("/workspace/integrations")}>Compare providers {@render arrow()}</button>
            <button type="button" onclick={() => finish("/workspace")}>Open workspace {@render arrow()}</button>
          </div>
        {/if}
      </div>
    {/key}
    {#if step > 0}
      <button class="back" type="button" onclick={() => goToStep(step - 1)}>{@render arrow()} Back</button>
    {/if}
  </section>
</main>

<style>
  header {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 9px;
    height: 54px;
    padding: 0 166px 0 17px;
    border-bottom: 1px solid var(--color-border-default);
    background: var(--color-surface-solid);
    font-size: 14px;
    font-weight: 700;
    letter-spacing: .13em;
  }
  header span {
    margin-left: 12px;
    padding-left: 20px;
    border-left: 1px solid var(--color-border-strong);
    color: var(--color-text-secondary);
    font: 500 11px/20px var(--font-mono);
    letter-spacing: .08em;
    text-transform: uppercase;
  }
  main {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(440px, 1fr);
    background: var(--color-surface-solid);
    min-height: calc(100dvh - 54px);
  }
  .visual {
    position: relative;
    overflow: hidden;
    border-right: 1px solid var(--color-border-default);
    background:
      radial-gradient(ellipse at 48% 50%, var(--color-brand-primary-soft), transparent 65%),
      var(--color-surface-0);
  }
  .scene { position: absolute; inset: 0; }
  .visual i {
    position: absolute;
    inset: 24px 24px auto;
    display: flex;
    justify-content: space-between;
    pointer-events: none;
  }
  .visual i:last-child { top: auto; bottom: 24px; }
  .visual i::before, .visual i::after {
    content: "";
    width: 12px;
    height: 12px;
    background: linear-gradient(currentColor, currentColor) center / 100% 1px no-repeat,
      linear-gradient(currentColor, currentColor) center / 1px 100% no-repeat;
    color: var(--color-text-tertiary);
  }
  section {
    width: min(100% - 68px, 410px);
    margin: auto;
    padding: 44px 0;
  }
  .stage-copy { display: grid; gap: 20px; margin-top: 42px; animation: reveal var(--duration-base) var(--ease-standard); }
  @keyframes reveal { from { opacity: 0; transform: translateY(4px); } }
  h1 {
    max-width: 13ch;
    scroll-margin-top: 68px;
    margin: 0;
    outline: none;
    font-size: clamp(2.6rem, 3.7vw, 3.6rem);
    line-height: 1.02;
    font-weight: 600;
    letter-spacing: -.048em;
    text-wrap: balance;
  }
  p { margin: 0; font-size: 16px; color: var(--color-text-secondary); line-height: 1.55; }
  .features { border-top: 1px solid var(--color-border-default); margin-block: 5px; }
  .features div {
    display: flex;
    gap: 14px;
    align-items: center;
    padding: 15px 0;
    border-bottom: 1px solid var(--color-border-default);
    color: var(--color-text-secondary);
    font-size: 13px;
    line-height: 1.45;
  }
  strong { display: block; margin-bottom: 2px; color: var(--color-text-primary); font-size: 15px; font-weight: 600; }
  main svg { flex-shrink: 0; width: 18px; height: 18px; stroke: currentColor; fill: none; stroke-linecap: round; stroke-width: 1.7; }
  .features svg { color: var(--color-chart-secondary); width: 23px; height: 23px; }
  .features div:last-child svg { color: var(--color-brand-primary); }
  label {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px;
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-sm);
    cursor: pointer;
    font-size: 14px;
    line-height: 1.5;
  }
  input { flex-shrink: 0; width: 17px; height: 17px; margin: 2px 0 0; accent-color: var(--color-brand-primary); }
  label:has(input:checked) { border-color: var(--color-brand-primary); background: var(--color-brand-primary-soft); }
  .choices { display: grid; gap: 10px; }
  button {
    display: flex;
    gap: 10px;
    justify-content: space-between;
    align-items: center;
    background: var(--color-surface-1);
    color: var(--color-text-primary);
    border: 1px solid var(--color-border-strong);
    padding: 12px 17px;
    min-height: 48px;
    cursor: pointer;
    border-radius: var(--radius-sm);
    font-size: 15px;
    font-weight: 600;
    transition: background var(--duration-fast), border-color var(--duration-fast);
  }
  button:hover { border-color: var(--color-brand-primary); background: var(--color-surface-2); }
  .primary { border-color: transparent; background: var(--color-brand-primary); color: var(--color-surface-0); }
  .primary:hover { background: color-mix(in srgb, var(--color-brand-primary), var(--color-text-primary) 14%); }
  .primary:disabled { background: var(--color-surface-2); color: var(--color-text-tertiary); border-color: transparent; cursor: not-allowed; }
  .back { background: none; border: none; margin-top: 12px; padding: 0; min-height: 38px; color: var(--color-text-secondary); font-size: 13px; }
  .back:hover { background: none; color: var(--color-text-primary); }
  .back svg { transform: rotate(180deg); }
  @media (max-width: 840px) {
    main { grid-template-columns: minmax(0, 1fr); grid-template-rows: clamp(135px, 25dvh, 280px) 1fr; }
    .visual { border: 0; border-bottom: 1px solid var(--color-border-default); }
    .visual i { inset: 12px 14px auto; }
    .visual i:last-child { bottom: 12px; }
    section { width: min(100% - 40px, 475px); padding-block: 26px; }
    .stage-copy { gap: 16px; margin-top: 25px; }
    h1 { max-width: none; font-size: clamp(2rem, 8.2vw, 2.5rem); }
    p { font-size: 15px; }
    .features div { padding-block: 11px; }
  }
  @media (max-width: 575px) {
    header { padding: 0 65px 0 10px; font-size: 12px; gap: 5px; }
    header span { display: none; }
  }
  @media (max-width: 840px) and (max-height: 620px) {
    main { grid-template-rows: 1fr; }
    .visual { display: none; }
  }
</style>
