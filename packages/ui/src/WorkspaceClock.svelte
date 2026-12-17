<script lang="ts">
  import { onMount, tick } from "svelte";
  import { clockFormatter, clockPreference, shownZone, type ClockMode } from "./workspaceClock";

  const id = $props.id();
  const choices = [
    { mode: "local", label: "Device time" },
    { mode: "utc", label: "UTC" },
    { mode: "alternate", label: "Alternate" },
  ] as const;
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let preferences: ReturnType<typeof clockPreference>;
  let mode = $state<ClockMode>("local");
  type ClockTime = ReturnType<ReturnType<typeof clockFormatter>>;
  let local = $state<ClockTime>();
  let utc = $state<ClockTime>();
  let now = $state(0);
  let open = $state(false);
  let cursor = $state(0);
  const current = $derived(shownZone(mode, now) === "local" ? local : utc);
  const selected = $derived(choices.findIndex(item => item.mode === mode));
  const location = $derived(local?.zone.split("/").at(-1)?.replaceAll("_", " ") ?? "");
  const name = $derived(choices[selected].label);

  onMount(() => {
    preferences = clockPreference(window, value => mode = value);
    const universal = clockFormatter("UTC");
    let device = clockFormatter();
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      if (document.hidden) return;
      const ms = Date.now();
      // Pick up device zone changes as well as DST, including after sleep.
      if (Math.floor(now / 60_000) !== Math.floor(ms / 60_000)) device = clockFormatter();
      now = ms;
      local = device(ms);
      utc = universal(ms);
      timer = setTimeout(refresh, 1000 - ms % 1000);
    }
    function resume() {
      device = clockFormatter();
      refresh();
    }
    refresh();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      clearTimeout(timer);
      preferences.destroy();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    };
  });

  async function focusItem(i: number) {
    cursor = (i + choices.length) % choices.length;
    open = true;
    await tick();
    if (open) root.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[cursor]?.focus();
  }
  function close() {
    open = false;
    trigger.focus();
  }
  function choose(value: ClockMode) {
    preferences.select(value);
    close();
  }
  function key(event: KeyboardEvent) {
    if (!root.contains(event.target as Node) || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowDown") void focusItem(open ? cursor + 1 : 0);
    else if (event.key === "ArrowUp") void focusItem(open ? cursor - 1 : choices.length - 1);
    else if (open && event.key === "Home") void focusItem(0);
    else if (open && event.key === "End") void focusItem(choices.length - 1);
    else if (open && (event.key === "Escape" || (event.key === "Tab" && event.shiftKey))) close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function outside(event: Event) {
    if (open && !root.contains(event.target as Node)) open = false;
  }
</script>

<svelte:window onpointerdown={outside} onfocusin={outside}/>
<div class="clock" bind:this={root}>
  <button type="button" class="trigger" class:wide={(current?.abbreviation.length ?? 0) > 4}
    bind:this={trigger} aria-haspopup="menu" onkeydown={key}
    aria-expanded={open} aria-controls={open ? id : undefined} aria-live="off"
    aria-label={"Clock display, " + name + (current ? ", " + current.time + " " + current.abbreviation : "")}
    title={current ? name + " · " + current.zone + " · " + current.offset : "Clock display"}
    onclick={() => open ? close() : focusItem(selected)}>
    <svg class="icon" width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8"/><path d="M10 5v5l3.5 2"/>
    </svg>
    <span class="time">{current?.time ?? "--:--:--"}</span>
    <span class="zone">{current?.abbreviation ?? "Local"}</span>
    <svg class="arrow" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
  </button>
  {#if open}
    <div class="popup">
      <h2>Clock display</h2>
      <div id={id} role="menu" aria-label="Clock display">
        {#each choices as item, i}
          <button type="button" class="choice" role="menuitemradio" onkeydown={key} aria-checked={mode === item.mode}
            tabindex={cursor === i ? 0 : -1} onclick={() => choose(item.mode)}>
            <span class="radio"></span>
            <span>
              <b>{item.label}</b>
              <small>{item.mode === "local" ? location + " · " + local?.offset :
                item.mode === "utc" ? "Coordinated Universal Time" : "Device time and UTC every 5 seconds"}</small>
            </span>
            {#if item.mode !== "alternate"}
              <span class="preview" aria-hidden="true">{item.mode === "utc" ? utc?.time : local?.time}</span>
            {/if}
          </button>
        {/each}
      </div>
      <p>Ledger and evidence times stay in UTC.</p>
    </div>
  {/if}
</div>

<style>
  button { border: 0; cursor: pointer; color: var(--color-text-secondary); background: none; }
  .trigger {
    display: flex; align-items: center; width: 156px; height: 34px; padding: 0 9px; gap: 7px;
    border: 1px solid var(--color-border-default); border-radius: 6px; background: var(--color-surface-1);
    font: 500 12px/1 var(--font-mono);
  }
  :global(:where(:root:not([data-glow="off"]))) :is(.trigger,.popup) {
    border-color: transparent;
    background: linear-gradient(var(--color-surface-1),var(--color-surface-1)) padding-box, var(--light-rim) border-box;
  }
  .trigger:hover, .trigger[aria-expanded=true] { border-color: var(--color-brand-primary); }
  .time { color: var(--color-text-primary); }
  .zone { font-size: 11px; color: var(--color-chart-secondary); white-space: nowrap; }
  svg { flex: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.6; fill: none; }
  .arrow { margin-left: auto; }
  .wide .icon { display: none; }
  .trigger.wide { gap: 5px; }
  .wide .zone { font-size: 10px; }
  .popup {
    position: fixed; right: 54px; top: 50px; width: min(344px, calc(100vw - 24px));
    max-height: calc(100dvh - 64px); overflow: auto;
    border: 1px solid var(--color-border-strong); border-radius: 9px; padding: 7px;
    background: var(--color-surface-1); box-shadow: 0 18px 54px #0005;
  }
  h2 { margin: 6px 9px 9px; color: var(--color-text-tertiary); text-transform: uppercase; letter-spacing: .1em; font: 500 11px var(--font-mono); }
  .choice { display: flex; align-items: center; width: 100%; padding: 10px; gap: 10px; border-radius: 6px; text-align: left; }
  .choice:hover, .choice:focus-visible { background: var(--color-surface-2); }
  .choice[aria-checked=true] { background: var(--color-brand-primary-soft); }
  .radio { width: 13px; height: 13px; flex: none; border-radius: 50%; border: 1px solid var(--color-text-tertiary); }
  [aria-checked=true] .radio { border: 4px solid var(--color-brand-primary); }
  b { font: 600 13px var(--font-sans); color: var(--color-text-primary); }
  small, p { display: block; font: 400 12px/1.4 var(--font-sans); overflow-wrap: anywhere; }
  small { margin-top: 2px; }
  .preview { margin-left: auto; font: 500 12px var(--font-mono); color: var(--color-chart-secondary); }
  p { margin: 6px 2px 0; padding: 10px 7px 4px; border-top: 1px solid var(--color-border-default); color: var(--color-text-tertiary); }
  @media (max-width: 740px) {
    .trigger, .trigger.wide { width: 74px; display: grid; justify-items: center; align-content: center; gap: 2px; padding: 0; }
    .icon, .arrow { display: none; }
    .zone { font-size: 10px; }
  }
  @media (max-width: 420px) {
    .popup { right: 12px; }
  }
  @media (max-width: 355px) {
    .trigger, .trigger.wide { width: 61px; font-size: 11px; }
    .zone, .wide .zone { font-size: 9px; }
  }
</style>
