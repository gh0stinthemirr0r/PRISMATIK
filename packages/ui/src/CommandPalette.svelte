<script lang="ts">
  export type CommandItem = {
    id: string;
    label: string;
    hint?: string;
    group?: string;
  };

  let {
    open = $bindable(false),
    commands = [],
    extraCommands = [],
    onSelect,
    onQueryChange,
  }: {
    open?: boolean;
    commands?: CommandItem[];
    extraCommands?: CommandItem[];
    onSelect?: (command: CommandItem) => void;
    onQueryChange?: (query: string) => void;
  } = $props();

  let query = $state("");
  let active = $state(0);
  let inputEl = $state<HTMLInputElement | null>(null);
  let panel: HTMLDialogElement;

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const locals = commands.filter((c) => {
      if (!q) return true;
      return (
        c.label.toLowerCase().includes(q) ||
        (c.hint?.toLowerCase().includes(q) ?? false) ||
        (c.group?.toLowerCase().includes(q) ?? false)
      );
    });
    const extras = extraCommands.filter((e) => !locals.some((l) => l.id === e.id));
    return [...locals, ...extras];
  });

  $effect(() => {
    if (!open) {
      panel?.close();
      query = "";
      active = 0;
    } else {
      panel.showModal();
      inputEl?.focus();
    }
  });

  $effect(() => {
    onQueryChange?.(query);
  });

  $effect(() => {
    if (active >= filtered.length) active = Math.max(0, filtered.length - 1);
    if (open) panel.querySelector("#command-" + active)?.scrollIntoView({ block: "nearest" });
  });

  function choose(item: CommandItem) {
    open = false;
    onSelect?.(item);
  }

  function onKeydown(event: KeyboardEvent) {
    if (!open || event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      open = false;
      return;
    }
    if (event.target !== inputEl) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      active = Math.min(active + 1, Math.max(0, filtered.length - 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      active = Math.max(active - 1, 0);
      return;
    }
    if (event.key === "Enter" && filtered[active]) {
      event.preventDefault();
      choose(filtered[active]);
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

  <dialog class="palette" bind:this={panel} aria-label="Command palette" oncancel={() => (open = false)}>
    <button class="palette__backdrop" type="button" tabindex="-1" aria-label="Close" onclick={() => (open = false)}></button>
    <div class="palette__panel">
      <div class="palette__field">
        <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
        </svg>
        <input
          class="palette__input"
          type="search"
          role="combobox"
          aria-label="Search &amp; Commands"
          aria-expanded={open}
          aria-controls="command-results"
          aria-activedescendant={filtered.length ? "command-" + active : undefined}
          oninput={() => (active = 0)}
          placeholder="Search &amp; Commands"
          bind:value={query}
          bind:this={inputEl}
        />
        <button type="button" class="palette__close" aria-label="Close command palette" onclick={() => (open = false)}>Esc</button>
      </div>
      <ul class="palette__list" id="command-results" role="listbox" aria-label="Search results">
        {#each filtered as item, index (item.id)}
          <li role="presentation">
            <button
              type="button"
              id={"command-" + index}
              tabindex="-1"
              class="palette__item"
              class:active={index === active}
              role="option"
              aria-selected={index === active}
              onclick={() => choose(item)}
              onpointermove={() => (active = index)}
            >
              <span class="palette__label">
                {#if item.group}<span class="palette__group">{item.group}</span>{/if}
                {item.label}
              </span>
              {#if item.hint}<span class="palette__hint">{item.hint}</span>{/if}
            </button>
          </li>
        {:else}
          <li class="palette__empty">
            {query.trim() ? "No matching commands or assets" : "No commands"}
          </li>
        {/each}
      </ul>
    </div>
  </dialog>

<style>
  .palette {
    position: fixed;
    inset: 0;
    z-index: 1000;
    margin: 0;
    max-width: none;
    max-height: none;
    width: 100%;
    height: 100dvh;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--color-text-primary);
    place-items: start center;
    grid-template-columns: minmax(0, 1fr);
    padding-top: 10px;
  }
  .palette[open] { display: grid; }
  .palette__backdrop {
    position: absolute;
    inset: 0;
    border: 0;
    background: color-mix(in srgb, var(--color-surface-0) 52%, transparent);
    backdrop-filter: blur(3px);
    cursor: default;
  }
  .palette__panel {
    position: relative;
    min-width: 0;
    width: min(460px, calc(100% - 24px));
  }
  .palette__field {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    height: 34px;
    margin: 0 auto;
    padding: 0 6px 0 11px;
    border: 1px solid var(--color-brand-primary);
    border-radius: 6px;
    background: var(--color-surface-solid);
    box-shadow: 0 0 0 3px var(--color-brand-primary-soft);
    animation: expand-finder 210ms var(--ease-standard) both;
  }
  .palette__field svg {
    flex: none;
    fill: none;
    stroke: var(--color-brand-primary);
    stroke-width: 1.7;
  }
  .palette__close {
    padding: 3px 6px;
    font: 11px var(--font-mono);
    background: var(--color-surface-2);
    color: var(--color-text-secondary);
    border: 1px solid var(--color-border-default);
    border-radius: 4px;
    cursor: pointer;
  }
  .palette__close:hover { color: var(--color-brand-primary); }
  .palette__input {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--color-text-primary);
    font: 13px var(--font-sans);
    outline: none;
  }
  .palette__input::placeholder { color: var(--color-text-tertiary); }
  .palette__list {
    max-height: min(400px, calc(100dvh - 64px));
    margin: 7px 0 0;
    padding: 6px;
    overflow: auto;
    overscroll-behavior: contain;
    list-style: none;
    background: var(--color-surface-solid);
    border: 1px solid var(--color-border-strong);
    border-radius: 8px;
    box-shadow: var(--shadow-panel);
    animation: palette-in 150ms var(--ease-standard) 60ms both;
  }
  :global(:root:not([data-glow="off"])) .palette__field {
    border-color: transparent;
    background: linear-gradient(var(--color-surface-solid),var(--color-surface-solid)) padding-box, var(--light-spectrum) border-box;
  }
  :global(:root:not([data-glow="off"])) .palette__list {
    border-color: transparent;
    background: linear-gradient(var(--color-surface-solid),var(--color-surface-solid)) padding-box, var(--light-rim) border-box;
  }
  .palette__item {
    display: flex;
    width: 100%;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    padding: 8px 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--color-text-primary);
    font: 13px var(--font-sans);
    cursor: pointer;
    text-align: left;
    transition:
      background-color var(--duration-fast) var(--ease-standard),
      border-color var(--duration-fast) var(--ease-standard),
      transform var(--duration-fast) var(--ease-standard);
  }
  .palette__item.active,
  .palette__item:hover {
    border-color: var(--color-brand-primary-soft);
    background: var(--color-brand-primary-soft);
    transform: translateX(2px);
  }
  :global(:root:not([data-glow="off"])) .palette__item.active {
    background: linear-gradient(105deg, color-mix(in srgb,var(--light-ray) 10%,transparent),
      color-mix(in srgb,var(--light-split) 9%,transparent) 45%, transparent);
    box-shadow: inset 2px 0 var(--light-ray);
  }
  .palette__item:is(.active,:hover) :is(.palette__hint,.palette__group) { color: var(--color-text-secondary); }
  .palette__label {
    display: inline-flex;
    flex-direction: column;
    gap: 2px;
    overflow-wrap: anywhere;
    font-weight: var(--font-weight-medium);
  }
  .palette__group {
    color: var(--color-text-tertiary);
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-regular);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .palette__hint {
    max-width: 49%;
    text-align: right;
    overflow-wrap: anywhere;
    color: var(--color-text-tertiary);
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
  }
  .palette__empty {
    padding: var(--space-4) var(--space-3);
    color: var(--color-text-tertiary);
    font-size: var(--font-size-sm);
  }
  @keyframes expand-finder {
    from { width: var(--workspace-search-rest, 252px); }
    to { width: 100%; }
  }
  @keyframes palette-in {
    from { opacity: 0; transform: translateY(-4px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (max-width: 600px) {
    .palette__input { font-size: 16px; }
    .palette__field { overflow: clip; }
    .palette__item { gap: 6px; }
    .palette__hint { font-size: 10px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .palette__field, .palette__list { animation: none; }
  }
</style>
