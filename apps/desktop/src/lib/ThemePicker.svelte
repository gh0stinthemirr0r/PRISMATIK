<script lang="ts">
  import { onMount, tick } from "svelte";
  import { defaults, readStudio, studioAccents, studioGroups, studioKey, type Studio } from "./styleStudio";

  // Ids are persisted. Swatches inherit the same tokens used by the desk and its charts.
  const themes = [
    ["dark", "Dark", "dark", "terminal midnight violet"],
    ["grey", "Grey", "dark", "terminal gray neutral slate"],
    ["light", "Light", "light", "terminal frosty lavender"],
    ["cyberpunk", "Cyberpunk", "dark", "terminal neon yellow cyan"],
    ["vaporwave", "Vaporwave", "dark", "terminal pastel pink purple"],
    ["synthwave", "Synthwave", "dark", "terminal neon pink violet"],
    ["dark-plus", "VS Code Dark+", "dark", "blue classic"],
    ["light-plus", "VS Code Light+", "light", "blue classic"],
    ["one-dark", "One Dark Pro", "dark", "atom blue"],
    ["dracula", "Dracula", "dark", "purple mint"],
    ["tokyo-night", "Tokyo Night", "dark", "indigo blue"],
    ["monokai", "Monokai", "dark", "lime green"],
    ["github-dark", "GitHub Dark", "dark", "blue ink"],
    ["github-light", "GitHub Light", "light", "blue paper"],
    ["nord", "Nord", "dark", "arctic blue ice"],
    ["solarized-dark", "Solarized Dark", "dark", "petrol teal amber"],
    ["solarized-light", "Solarized Light", "light", "sand cream teal"],
    ["gruvbox-dark", "Gruvbox Dark", "dark", "warm olive yellow"],
    ["gruvbox-light", "Gruvbox Light", "light", "warm ochre cream"],
    ["night-owl", "Night Owl", "dark", "deep blue purple"],
    ["light-owl", "Light Owl", "light", "blue lilac"],
    ["material-ocean", "Material Ocean", "dark", "navy cyan"],
    ["material-palenight", "Material Palenight", "dark", "lavender periwinkle"],
    ["material-lighter", "Material Lighter", "light", "aqua silver"],
    ["catppuccin-mocha", "Catppuccin Mocha", "dark", "pink mauve pastel"],
    ["catppuccin-latte", "Catppuccin Latte", "light", "mauve pastel"],
    ["catppuccin-frappe", "Catppuccin Frappé", "dark", "periwinkle pastel"],
    ["rose-pine", "Rosé Pine", "dark", "plum rose gold"],
    ["rose-pine-dawn", "Rosé Pine Dawn", "light", "rose gold paper"],
    ["ayu-mirage", "Ayu Mirage", "dark", "slate orange"],
    ["ayu-light", "Ayu Light", "light", "marigold cream"],
    ["cobalt2", "Cobalt2", "dark", "sunflower marine blue"],
    ["shades-of-purple", "Shades of Purple", "dark", "indigo gold"],
    ["winter-is-coming", "Winter is Coming", "dark", "ice blue"],
    ["andromeda", "Andromeda", "dark", "neon coral turquoise"],
    ["horizon", "Horizon", "dark", "coral peach"],
    ["kanagawa", "Kanagawa", "dark", "ink wave gold"],
    ["everforest", "Everforest", "dark", "sage moss green"],
    ["everforest-light", "Everforest Light", "light", "sage grass"],
    ["one-light", "One Light", "light", "atom lilac"],
    ["poimandres", "Poimandres", "dark", "mint blue"],
    ["vitesse-dark", "Vitesse Dark", "dark", "graphite turquoise"],
    ["vitesse-light", "Vitesse Light", "light", "white jade"],
    ["quiet-light", "Quiet Light", "light", "ivory violet"],
    ["kimbie-dark", "Kimbie Dark", "dark", "brown sand earth"],
    ["high-contrast", "High Contrast", "dark", "accessible black yellow"],
    ["high-contrast-light", "High Contrast Light", "light", "accessible black white"],
    ["amber", "Amber Terminal", "dark", "terminal bloom gold orange"],
    ["oceanic-next", "Oceanic Next", "dark", "deep teal lagoon"],
    ["phosphor", "Phosphor", "dark", "terminal green crt"],
  ] as const;
  const categories = ["All", "Dark", "Light", "Favorites"] as const;
  const themeKey = "prismatik-theme";
  const favoritesKey = "prismatik-favorite-themes";
  const panelId = $props.id();
  const valid = (id: unknown): id is string => themes.some(([key]) => key === id);
  const normalize = (text: string) => text.toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/vs\s*code/g, "vscode").trim();

  let value = $state("dark");
  let editing = $state(false);
  let preferences = $state.raw<Studio>(defaults);
  let swatches = $state.raw<ReturnType<typeof studioAccents>>([]);
  let localOnly = $state(false);
  const accent = $derived(swatches.find(s => s.name === preferences.accent));
  let favorites = $state<string[]>([]);
  let open = $state(false);
  let query = $state("");
  let category = $state<typeof categories[number]>("All");
  let current = $state("");
  let trigger: HTMLButtonElement;
  let panel = $state<HTMLDivElement>();
  let search = $state<HTMLInputElement>();
  let grid = $state<HTMLDivElement>();
  const name = $derived(themes.find(([key]) => key === value)?.[1] ?? "Dark");
  const terms = $derived(normalize(query).split(/\s+/));
  const results = $derived(themes.filter(([id, title, scheme, tags]) => {
    if (category === "Favorites" && !favorites.includes(id)) return false;
    if ((category === "Dark" || category === "Light") && scheme !== category.toLowerCase()) return false;
    const collection = tags.startsWith("terminal") ? "terminal" : "vscode";
    const haystack = normalize([id, title, scheme, collection, tags].join(" "));
    return terms.every(term => haystack.includes(term));
  }));
  const cursor = $derived(Math.max(0, results.findIndex(([id]) => id === current)));

  function show(id: string | null) {
    value = valid(id) ? id : "dark";
    const root = document.documentElement;
    if (root.dataset.theme !== value) root.dataset.theme = value;
    const css = getComputedStyle(root);
    swatches = studioAccents(css.colorScheme, ["0", "1", "2", "3", "solid"]
      .map(key => css.getPropertyValue("--color-surface-" + key).trim()));
    apply(preferences);
  }

  function apply(next: Studio) {
    preferences = next;
    const root = document.documentElement;
    for (const { id } of studioGroups) {
      if (root.dataset[id] !== next[id]) root.dataset[id] = next[id];
    }
    const chosen = swatches.find(s => s.name === next.accent);
    if (chosen) root.style.setProperty("--color-brand-primary", chosen.hex);
    else root.style.removeProperty("--color-brand-primary");
    const color = chosen?.hex ?? "theme";
    if (root.dataset.accent !== color) root.dataset.accent = color;
  }

  function update(change: Partial<Studio>) {
    apply({ ...preferences, ...change });
    try {
      localStorage.setItem(studioKey, JSON.stringify(preferences));
      localOnly = false;
    } catch { localOnly = true; }
  }

  function readFavorites(raw: string | null) {
    try {
      const list: unknown = JSON.parse(raw ?? "[]");
      if (Array.isArray(list)) return [...new Set(list.filter(valid))];
    } catch { /* Discard an unreadable list. */ }
    return [];
  }

  onMount(() => {
    try {
      preferences = readStudio(localStorage.getItem(studioKey));
      show(localStorage.getItem(themeKey));
      favorites = readFavorites(localStorage.getItem(favoritesKey));
    } catch {
      localOnly = true;
      show("dark");
    }
    const sync = (event: StorageEvent) => {
      if (event.key === themeKey || event.key === null) show(event.newValue);
      if (event.key === favoritesKey || event.key === null) favorites = readFavorites(event.newValue);
      if (event.key === studioKey || event.key === null) apply(readStudio(event.newValue));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  });

  function close() {
    open = false;
    trigger.focus({ preventScroll: true });
  }

  function choose(id: string) {
    show(id);
    try { localStorage.setItem(themeKey, value); } catch { /* Session only. */ }
    close();
  }

  function focusTile(index: number) {
    if (!results.length) return search?.focus();
    const at = Math.min(Math.max(index, 0), results.length - 1);
    current = results[at][0];
    grid?.querySelectorAll<HTMLButtonElement>(".apply")[at]?.focus();
  }

  async function favorite(id: string, index: number) {
    favorites = favorites.includes(id) ? favorites.filter(key => key !== id) : [...favorites, id];
    try { localStorage.setItem(favoritesKey, JSON.stringify(favorites)); } catch { /* Session only. */ }
    if (category === "Favorites") {
      await tick();
      focusTile(index);
    }
  }

  async function toggle() {
    if (open) return close();
    editing = false;
    current = value;
    category = "All";
    query = "";
    open = true;
    await tick();
    // Avoid opening a software keyboard over the swatches on touch devices.
    if (matchMedia("(pointer: coarse)").matches) focusTile(cursor);
    else {
      search?.focus({ preventScroll: true });
      grid?.querySelector<HTMLButtonElement>(".apply[aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
    }
  }

  function filter(next: typeof categories[number]) {
    current = "";
    category = next;
    if (grid) grid.scrollTop = 0;
  }

  function outside(event: Event) {
    const target = event.target as Node;
    if (open && !panel?.contains(target) && !trigger.contains(target)) open = false;
  }

  function keys(event: KeyboardEvent) {
    if (!open || event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || !grid) return;
    if (event.target === search) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        focusTile(event.key === "ArrowDown" ? cursor : results.length - 1);
      } else if (event.key === "Enter" && results.length) {
        event.preventDefault();
        choose(results[cursor][0]);
      }
      return;
    }
    if (!grid.contains(event.target as Node) || !results.length) return;
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const destinations: Record<string, number> = {
      ArrowRight: cursor + 1, ArrowLeft: cursor - 1,
      ArrowDown: cursor + columns, ArrowUp: cursor - columns,
      Home: 0, End: results.length - 1,
    };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && cursor < columns) search?.focus();
    else focusTile(destinations[event.key]);
  }
</script>

<svelte:window onpointerdown={outside} onfocusin={outside} onkeydown={keys} />

{#snippet star(filled: boolean)}
  <svg width="14" height="14" viewBox="0 0 20 20" fill={filled ? "currentColor" : "none"} aria-hidden="true">
    <path d="m10 2 2.55 5.25 5.75.84-4.16 4.06.98 5.74L10 15.16l-5.12 2.73.98-5.74L1.7 8.09l5.75-.84Z" />
  </svg>
{/snippet}

{#snippet dispersion()}
  <span class="dispersion" aria-hidden="true">
    <svg viewBox="0 0 148 40" preserveAspectRatio="none">
      <path d="M-4 24 48 20 149-15 149-9 48 21Z" fill="var(--light-split)"/>
      <path d="M48 21 149-8 149 10Z" fill="var(--light-ray)" opacity=".84"/>
      <path d="M48 21 149 11 149 24Z" fill="var(--light-split)"/>
      <path d="M48 21 149 26 149 50Z" fill="var(--light-scatter)" opacity=".85"/>
      <path d="M-5 24 47 20 48 9 49 20 98 13 50 22 48 29 47 22Z" fill="var(--light-core)"/>
    </svg>
  </span>
{/snippet}

<button class="trigger" bind:this={trigger} type="button" title={"Theme · " + name}
  aria-label={"Change theme, " + name} aria-haspopup="dialog" aria-expanded={open}
  aria-controls={open ? panelId : undefined} onclick={toggle}>
  <svg width="19" height="19" fill="none" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M11.7 3a9 9 0 1 0 0 18c2.6 0 1.7-2.2 1.7-3.5 0-1.9 1.3-2.6 3.2-2.6H18c2 0 3-1.4 3-3.3C21 6.9 16.6 3 11.7 3Z" />
    <circle cx="7" cy="12" r="1.55" fill="var(--light-ray)" />
    <circle cx="10.5" cy="8" r="1.55" fill="var(--light-split)" />
    <circle cx="15.5" cy="9" r="1.55" fill="var(--light-scatter)" />
  </svg>
</button>

{#if open}
  <div class="picker" bind:this={panel} role="dialog" id={panelId} aria-label="Choose a color theme">
    <header>
      <div class="views" role="group" aria-label="Appearance">
        <button type="button" aria-pressed={!editing} onclick={() => editing = false}>Themes</button>
        <button type="button" aria-pressed={editing} onclick={() => editing = true}>Style studio</button>
      </div>
      <span class="active">{name}</span>
      <button class="icon" type="button" onclick={close} aria-label="Close themes">
        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
      </button>
    </header>
    {#if editing}
      <div class="studio">
        <div class="specimen">
          <strong>Aa</strong>
          <div><b>{name}</b><span>{accent?.name ?? "Theme"} accent · {preferences.density} spacing</span></div>
          {@render dispersion()}
        </div>
        {#each studioGroups as group}
          <div class="setting">
            <span>{group.label}</span>
            <div class="choices" role="group" aria-label={group.label}>
              {#each group.options as [key, label]}
                <button type="button" aria-pressed={preferences[group.id] === key}
                  onclick={() => update({ [group.id]: key })}>{label}</button>
              {/each}
            </div>
          </div>
        {/each}
        <div class="setting">
          <span>Accent</span>
          <div class="accents" role="group" aria-label="Interface accent">
            <button type="button" aria-pressed={!accent} onclick={() => update({ accent: "Theme" })}>Theme</button>
            {#each swatches as chip}
              <button type="button" class="swatch" aria-label={chip.name} title={chip.name}
                aria-pressed={accent?.name === chip.name} style:--chip={chip.hex}
                onclick={() => update({ accent: chip.name })}>
                {#if accent?.name === chip.name}
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.7"/></svg>
                {/if}
              </button>
            {/each}
          </div>
        </div>
        <p role="status">
          {#if accent}{accent.name} · {accent.hex} · at least {(Math.floor(accent.ratio * 100) / 100).toFixed(2)}∶1 contrast.
          {:else}Using this theme’s original accent.{/if}
          Glow controls decorative light. Market gain and loss colors stay unchanged.
        </p>
        <footer>
          <button type="button" onclick={() => update(defaults)}>Reset style</button>
          <span>{localOnly ? "Session only" : "Saved locally"}</span>
          <button type="button" class="done" onclick={close}>Done</button>
        </footer>
      </div>
    {:else}
    <label class="search">
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="8.5" cy="8.5" r="5.8" /><path d="m13 13 4.5 4.5" />
      </svg>
      <input type="search" aria-label="Search themes by name or color" placeholder="Search by name or color"
        bind:this={search} bind:value={query} oninput={() => filter(category)} autocomplete="off" spellcheck="false" />
      <span role="status" aria-label="Matching themes">{results.length} / {themes.length}</span>
    </label>
    <div class="categories" role="group" aria-label="Filter themes">
      {#each categories as item}
        <button type="button" aria-pressed={item === category} onclick={() => filter(item)}>
          {#if item === "Favorites"}{@render star(favorites.length > 0)}{/if}{item}
        </button>
      {/each}
    </div>
    <div class="tiles" bind:this={grid}>
      {#each results as [id, title, scheme], index (id)}
        {@const saved = favorites.includes(id)}
        <div class="tile">
          <button type="button" class="apply" aria-label={title + ", " + scheme + " theme"}
            tabindex={index === cursor ? 0 : -1} aria-pressed={value === id}
            onfocus={() => current = id} onclick={() => choose(id)}>
            <span class="preview" data-theme={id} aria-hidden="true">
              {@render dispersion()}
              <i></i><i></i><i></i><i></i><i></i>
              {#if value === id}
                <svg class="check" width="18" height="18" viewBox="0 0 16 16" fill="none"><path d="m3 8 3.2 3.2L13 4.7" /></svg>
              {/if}
            </span>
            <span class="title">{title}</span>
          </button>
          <button type="button" class="icon save" aria-label={"Favorite " + title}
            title={saved ? "Remove from favorites" : "Add to favorites"} aria-pressed={saved}
            tabindex={index === cursor ? 0 : -1} onfocus={() => current = id}
            onclick={() => favorite(id, index)}>
            {@render star(saved)}
          </button>
        </div>
      {:else}
        <div class="empty" role="status">
          {#if category === "Favorites" && !favorites.length}
            <strong>No favorites yet</strong>
            <span>Use the star on a theme to save it here.</span>
          {:else}
            <strong>No matching themes</strong>
          {/if}
          <button type="button" onclick={() => { query = ""; filter("All"); search?.focus(); }}>Show all themes</button>
        </div>
      {/each}
    </div>
    {/if}
  </div>
{/if}

<style>
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: var(--color-text-secondary);
    font: 500 12px var(--font-sans);
    cursor: pointer;
  }
  svg { flex: none; }
  path, .search circle { stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.6; }
  .trigger {
    position: fixed;
    z-index: 100;
    top: 10px;
    right: 12px;
    width: 34px;
    height: 34px;
    border-radius: 6px;
    background: linear-gradient(var(--color-surface-1),var(--color-surface-1)) padding-box, var(--light-rim) border-box;
    color: var(--color-text-primary);
    box-shadow: 0 0 16px -3px color-mix(in srgb,var(--light-scatter) calc(22% * var(--light-power)),transparent);
  }
  .trigger:hover, .trigger[aria-expanded="true"] {
    border-color: var(--color-brand-primary);
    color: var(--color-text-primary);
  }
  .picker {
    position: fixed;
    right: 12px;
    top: 50px;
    z-index: 101;
    width: min(460px, calc(100vw - 24px));
    max-height: min(566px, calc(100dvh - 62px));
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 10px 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
    border: 1px solid transparent;
    border-radius: 10px;
    background: linear-gradient(var(--color-surface-1),var(--color-surface-1)) padding-box, var(--light-rim) border-box;
    box-shadow: 0 18px 65px -10px #0007;
    font: 12px var(--font-sans);
    color: var(--color-text-primary);
  }
  header, .categories, .search { display: flex; align-items: center; flex: none; }
  header { gap: 12px; }
  .views, .choices, .specimen, .accents, footer { display: flex; align-items: center; gap: 5px; }
  .views { flex: none; }
  .views button, .choices button, footer button, .accents button {
    padding: 0 9px;
    min-height: 31px;
  }
  .views button:hover, .studio button:hover { border-color: var(--color-border-strong); }
  .views button[aria-pressed="true"], .studio button[aria-pressed="true"] {
    color: var(--color-brand-primary);
    background: var(--color-brand-primary-soft);
  }
  .studio { display: grid; gap: 13px; padding: 3px 1px; }
  .specimen {
    position: relative;
    overflow: hidden;
    isolation: isolate;
    padding: 12px 14px;
    gap: 14px;
    border: 1px solid var(--color-border-default);
    border-radius: 7px;
    background: linear-gradient(115deg, var(--color-brand-primary-soft), transparent), var(--color-surface-solid);
  }
  .specimen .dispersion {
    inset: 0 0 0 auto;
    width: 35%;
    opacity: calc(.84 * var(--light-power));
    mask-image: linear-gradient(90deg,transparent,#000 62%);
    z-index: -1;
  }
  .specimen .dispersion svg { animation: breathe 6s ease-in-out infinite alternate; }
  @keyframes breathe {
    to { transform: translateX(4%) scale(1.08) skewX(calc(-.5 * var(--light-bend))); }
  }
  .specimen strong { color: var(--color-brand-primary); font: 500 32px var(--font-sans); }
  .specimen b { display: block; margin-bottom: 3px; font: 600 14px var(--font-sans); }
  .specimen span, footer span { font: 11px var(--font-mono); color: var(--color-text-secondary); }
  .setting { display: grid; grid-template-columns: 73px minmax(0, 1fr); gap: 8px; align-items: center; }
  .setting > span { color: var(--color-text-secondary); font-weight: 500; }
  .choices { background: var(--color-surface-solid); border: 1px solid var(--color-border-default); border-radius: 6px; padding: 2px; gap: 2px; }
  .choices button { flex: 1 1 0; padding-inline: 2px; }
  .accents { gap: 3px; flex-wrap: wrap; justify-content: space-between; }
  .accents button:first-child, footer button { border-color: var(--color-border-default); }
  .accents .swatch {
    width: 33px;
    height: 33px;
    border-radius: 50%;
    padding: 0;
    position: relative;
    isolation: isolate;
  }
  .accents .swatch[aria-pressed="true"] { color: var(--color-surface-0); border-color: var(--chip); }
  .swatch::before { content: ""; position: absolute; inset: 4px; border-radius: 50%; background: var(--chip); z-index: -1; }
  .studio p { color: var(--color-text-secondary); font-size: 12px; margin: 0; line-height: 1.45; }
  footer { border-top: 1px solid var(--color-border-default); padding-top: 11px; }
  footer span { margin: 0 auto; }
  footer .done { color: var(--color-surface-0); background: var(--color-brand-primary); font-weight: 600; }
  .active {
    margin-left: auto;
    max-width: 60%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font: 500 11px var(--font-mono);
    color: var(--color-brand-primary);
  }
  .icon { width: 28px; height: 28px; flex: none; }
  .icon:hover, .categories button:hover { background: var(--color-surface-2); color: var(--color-text-primary); }
  .search {
    border: 1px solid var(--color-border-default);
    border-radius: 6px;
    background: var(--color-surface-0);
    font: 11px var(--font-mono);
    color: var(--color-text-tertiary);
    gap: 8px;
    padding: 0 10px;
  }
  .search:focus-within { border-color: var(--color-brand-primary); box-shadow: 0 0 0 2px var(--color-brand-primary-soft); }
  .search input:focus-visible { outline: none; }
  input {
    min-width: 0;
    flex: 1;
    height: 35px;
    font: 13px var(--font-sans);
    color: var(--color-text-primary);
    background: transparent;
    border: 0;
    outline: 0;
    padding: 0;
  }
  input::placeholder { color: var(--color-text-tertiary); opacity: 1; }
  .categories { gap: 4px; }
  .categories button { min-height: 29px; padding: 0 10px; }
  .categories button[aria-pressed="true"] {
    background: var(--color-brand-primary-soft);
    color: var(--color-brand-primary);
  }
  .categories button:last-child { margin-left: auto; }
  .tiles {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
    min-height: 76px;
    margin: -4px -4px 0;
    padding: 4px;
    scroll-padding: 5px 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .tile { position: relative; }
  .apply {
    width: 100%;
    height: 100%;
    padding: 6px;
    border-color: var(--color-border-default);
    border-radius: 7px;
    background: var(--color-surface-solid);
    text-align: left;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: start;
    justify-items: start;
    gap: 5px;
  }
  .apply:hover { border-color: var(--color-border-strong); background: var(--color-surface-2); }
  .apply[aria-pressed="true"] {
    border-color: var(--color-brand-primary);
    color: var(--color-text-primary);
    background: var(--color-brand-primary-soft);
  }
  .title { padding-inline: 1px 23px; overflow-wrap: anywhere; min-height: 20px; display: flex; align-items: center; }
  .preview {
    position: relative;
    overflow: hidden;
    width: 100%;
    height: 47px;
    padding: 4px 5px;
    border-radius: 4px;
    display: flex;
    align-items: flex-end;
    gap: 2px;
    background: var(--color-surface-0);
    border: 1px solid var(--color-border-strong);
  }
  .dispersion {
    position: absolute;
    inset: 0 0 12px;
    background:
      radial-gradient(ellipse 23% 34% at 33% 53%,color-mix(in srgb,var(--light-ray) 72%,transparent),transparent),
      radial-gradient(ellipse 65% 93% at 61% 57%,color-mix(in srgb,var(--light-split) 37%,transparent),transparent);
  }
  .dispersion svg {
    width: 100%;
    height: 100%;
    transform-origin: 33% 53%;
    transform: skewX(var(--light-bend));
    mask-image: linear-gradient(90deg,transparent,#000 22% 45%,#0003 100%);
    transition: transform var(--duration-base) var(--ease-standard);
  }
  .dispersion path { stroke: none; }
  .apply:is(:focus-visible,:hover) .dispersion svg { transform: scale(1.14) skewX(calc(-1 * var(--light-bend))); }
  .check { position: absolute; right: 4px; top: 4px; padding: 2px; color: var(--color-surface-0); background: var(--color-text-primary); border-radius: 50%; }
  .check path { stroke-width: 2.4; }
  i { height: 6px; border-radius: 1px; background: var(--color-brand-primary); flex: 1.4; }
  i:nth-of-type(2) { background: var(--color-chart-secondary); }
  i:nth-of-type(3) { background: var(--color-chart-accent); flex: 1; }
  i:nth-of-type(4) { background: var(--color-up); flex: 1; }
  i:nth-of-type(5) { background: var(--color-down); flex: 1; }
  .save { position: absolute; right: 2px; bottom: 3px; color: var(--color-text-tertiary); }
  .save[aria-pressed="true"] { color: var(--color-stale); }
  :global(:root[data-motion="reduce"]) .specimen .dispersion svg { animation: none; }
  :global(:root[data-glow="off"]) :is(.trigger,.picker) { background:var(--color-surface-1); border-color:var(--color-border-strong); }
  :global(:root[data-glow="off"]) .specimen .dispersion { display:none; }
  @media (prefers-reduced-motion:reduce) { .specimen .dispersion svg { animation: none; } }
  .empty {
    grid-column: 1 / -1;
    display: grid;
    justify-items: center;
    align-content: center;
    gap: 7px;
    padding: 16px 0;
    color: var(--color-text-secondary);
  }
  .empty button { min-height: 32px; padding: 0 10px; border-color: var(--color-border-strong); color: var(--color-brand-primary); }
  @media (max-width: 425px) {
    .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .picker { padding-inline: 9px; }
    .categories { gap: 1px; }
    .categories button { padding-inline: 6px; min-height: 34px; }
    header { gap: 6px; }
    .search { gap: 5px; padding: 0 7px; }
    .views { gap: 2px; }
    .views button { padding-inline: 6px; }
    .setting { grid-template-columns: minmax(0, 1fr); gap: 4px; }
    .studio { gap: 10px; }
    .accents .swatch { width: 29px; height: 29px; min-height: 29px; }
    .accents button:first-child { padding-inline: 5px; }
    .specimen { padding: 8px 10px; }
    .specimen .dispersion { width: 25%; }
    footer span { font: 11px var(--font-sans); }
  }
  @media (pointer: coarse) {
    input { font-size: 16px; }
    .icon { width: 34px; height: 34px; }
    .save { bottom: 0; right: 1px; }
    .title { padding-right: 27px; }
  }
  @media (max-height: 375px) {
    .picker { gap: 5px; padding-block: 6px; }
    .specimen { display: none; }
  }
</style>
