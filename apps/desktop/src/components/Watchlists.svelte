<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { feeds, issues } from "$lib/feed";
  import { instruments, maxAge, sources, type Market } from "$lib/markets";
  import { activeList, createWatchlists, emptyWatch, maxItems, maxLists, maxName,
    searchWatch, watchId, type WatchItem, type WatchList } from "$lib/watchlists";
  import { discoverWatch, watchQuotes, type WatchRows } from "$lib/watchLive";
  import { validSymbol } from "$lib/watchWire";
  import AssetMark from "./AssetMark.svelte";
  import WatchQuotes from "./WatchQuotes.svelte";

  const id = $props.id();
  const book = createWatchlists();
  const known = new Map(instruments.map(asset => [watchId(asset), asset]));
  const markets = ["crypto", "stocks"] as const;
  const categories = [["all","All"], ["crypto","Crypto"], ["stocks","US stocks"]] as const;
  const perPage = 8;
  let library = $state.raw(emptyWatch());
  const active = $derived(activeList(library));
  const added = $derived(new Set(active.items.map(watchId)));
  const hasFeed = $derived(active.items.some(item => $feeds[item.market]));
  let visible = $state(false);
  let subscription = $state("");
  const subscribed = $derived(subscription === active.id && !!active.items.length);
  const quoteScope = $derived(subscribed ? active.items.map(item =>
    watchId(item) + ($feeds[item.market] ? "+" : "-")).join(",") : "");
  let quotes = $state.raw<WatchRows>({});
  let notice = $state("");
  let undone = $state.raw<WatchItem | null>(null);
  let listHost: HTMLElement, panel: HTMLElement, search: HTMLInputElement, resultsHost: HTMLElement;
  let dialog: HTMLDialogElement;
  let nameField = $state<HTMLInputElement>();
  let mode = $state<"create" | "rename" | "delete">("create");
  let target = $state.raw<WatchList>();
  let name = $state("");
  let validation = $state("");
  let query = $state("");
  let category = $state<typeof categories[number][0]>("all");
  let page = $state(0);
  let pairs = $state.raw<WatchItem[]>([]);
  let stocks = $state.raw<WatchItem[]>([]);
  let task = $state.raw<{ market:Market; term:string; controller:AbortController } | null>(null);
  let message = $state("");
  let failed = $state(false);
  let feedback = $state<Market>();
  const term = $derived(query.trim().toUpperCase());
  const pairQuery = $derived(term.match(/^([A-Z0-9]{1,12})[\s/-]+USD$/)?.[1]);
  const exact = $derived(validSymbol("stocks", term));
  const candidates = $derived([...instruments, ...library.lists.flatMap(list => list.items), ...pairs, ...stocks]);
  const results = $derived(searchWatch(pairQuery ?? term, candidates.filter(item =>
    (category === "all" || category === item.market) && (!pairQuery || item.market === "crypto")), candidates.length));
  const pages = $derived(Math.ceil(results.length / perPage));
  const current = $derived(Math.max(0, Math.min(page, pages - 1)));
  const batch = $derived(results.slice(current * perPage, (current + 1) * perPage));
  const warnings = $derived.by(() => {
    if (!subscribed) return [];
    return markets.flatMap(market => {
      if (!active.items.some(item => item.market === market)) return [];
      if (!$feeds[market]) return [sources[market] + " is off."];
      const rows = active.items.filter(item => item.market === market).map(item => quotes[watchId(item)]);
      const error = rows.find(row => row?.status === "error" && row.issue)?.issue;
      if (error) return [sources[market] + " · " + issues[error]];
      if (rows.every(row => row?.status === "stale")) {
        return [market === "stocks" ? "No recent IEX trades. Check US market hours." : "Kraken quotes are out of date."];
      }
      return [];
    });
  });

  onMount(() => {
    const visibility = () => visible = !document.hidden;
    visibility();
    document.addEventListener("visibilitychange", visibility);
    let opening = true;
    const unsubscribe = book.mount(next => {
      const previous = library.active;
      library = next;
      // Restore only when entering Lists. A pause in another window stops
      // this reader, but enabling there cannot start another one here.
      if (opening) subscription = next.subscription ?? "";
      else if (subscription !== next.subscription) subscription = "";
      opening = false;
      if (previous !== next.active) {
        undone = null;
        notice = "";
        void showTab();
      }
    });
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      task?.controller.abort();
      unsubscribe();
    };
  });
  $effect(() => {
    quotes = {};
    // The reader owns visibility and cancellation. Renames or changes to
    // another market leave the current quote rotation untouched.
    if (quoteScope) return untrack(() => watchQuotes(active.items, $feeds, rows => quotes = rows));
  });
  $effect(() => {
    if (!$feeds.crypto) pairs = [];
    if (!$feeds.stocks) stocks = [];
    if (feedback && !$feeds[feedback]) message = "";
    if (task && (!visible || !$feeds[task.market] || (category !== "all" && category !== task.market) ||
      (task.market === "stocks" && term !== task.term))) {
      task.controller.abort();
      task = null;
      message = "";
    }
  });

  async function showTab(focus = false) {
    await tick();
    const button = listHost?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!button) return;
    if (button.offsetLeft < listHost.scrollLeft || button.offsetLeft + button.offsetWidth > listHost.scrollLeft + listHost.clientWidth) {
      listHost.scrollLeft = Math.max(0, button.offsetLeft - 10);
    }
    if (focus) button.focus({ preventScroll: true });
  }
  async function begin(action: typeof mode) {
    mode = action;
    target = active;
    name = action === "rename" ? active.name : "";
    validation = "";
    await tick();
    dialog.showModal();
    if (action !== "delete") nameField?.select();
  }
  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (mode !== "create" && target !== active) {
      validation = "This list changed in another view. Close this window and try again.";
      return;
    }
    validation = mode === "create" ? book.create(name) : mode === "rename" ? book.rename(name) : book.removeList();
    if (validation) return;
    dialog.close();
    notice = mode === "delete" ? "List deleted." : mode === "create" ? "List created." : "List renamed.";
    undone = null;
    void showTab(true);
  }
  function toggle(item: WatchItem) {
    const removing = added.has(watchId(item));
    const problem = book.toggle(item);
    undone = !problem && removing ? item : null;
    notice = problem || item.symbol + (removing ? " removed." : " added.");
  }
  function toggleUpdates() {
    const start = !subscribed;
    if (start && !hasFeed) return;
    notice = book.setSubscription(active.id, start);
    undone = null;
    if (!notice) subscription = start ? active.id : "";
  }
  function editQuery() {
    page = 0;
    message = "";
  }
  function resultKeys(event: KeyboardEvent) {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && !(event.target === search && event.key === "Enter")) return;
    event.preventDefault();
    const buttons = [...resultsHost.querySelectorAll<HTMLButtonElement>("button")];
    const index = buttons.findIndex(button => button === event.target);
    if (event.key !== "ArrowUp") buttons[Math.min(buttons.length - 1, index + 1)]?.focus();
    else if (index <= 0) search.focus();
    else buttons[index - 1].focus();
  }
  async function lookup(market: Market) {
    if (task || !visible || !$feeds[market] || (market === "stocks" && !exact)) return;
    const controller = new AbortController();
    const request = { market, term, controller };
    task = request;
    feedback = market;
    failed = false;
    message = "";
    try {
      const found = await discoverWatch(market, request.term, $feeds[market], controller.signal);
      if (controller.signal.aborted || task !== request || !visible || !$feeds[market]) return;
      if (typeof found === "string") {
        failed = true;
        message = found === "invalid" ? "Enter an exact US ticker." : found === "disabled"
          ? "Enable the source first." : sources[market] + " · " + issues[found];
      } else if (market === "crypto") {
        pairs = found;
        message = found.length.toLocaleString() + " USD pairs loaded.";
        page = 0;
      } else if (request.term === term) {
        stocks = searchWatch("", [...found, ...stocks], maxItems);
        message = found.length ? term + " found on IEX." : "No current IEX match for " + term + ".";
        page = 0;
      }
    } catch {
      if (!controller.signal.aborted) { failed = true; message = "Lookup unavailable. Check the local connector."; }
    } finally { if (task === request) task = null; }
  }
</script>

{#snippet plus()}
  <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M3 10h14M10 3v14"/></svg>
{/snippet}
{#snippet magnifier()}
  <svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5 5"/></svg>
{/snippet}

<div class="workspace">
  <header class="headline">
    <h1>Watchlists</h1>
    <div class="sources">
      {#each markets as market}
        <a href={"/workspace/integrations?provider=" + (market === "crypto" ? "kraken" : "alpaca")}
          title={"Manage " + sources[market] + " in Feeds"}>
          <span>{sources[market]}</span>
          <small class:on={$feeds[market]}>{$feeds[market] ? "On" : "Off"}</small>
          <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M4 16 16 4M6 4h10v10"/></svg>
        </a>
      {/each}
    </div>
  </header>
  <div class="tabs">
    <div class="lists" role="group" aria-label="Your watchlists" bind:this={listHost}>
      {#each library.lists as list (list.id)}
        <button type="button" aria-pressed={list.id === active.id} title={list.name}
          onclick={() => book.select(list.id)}>
          {#if list.id === "favorites"}<svg aria-hidden="true" viewBox="0 0 20 20"><path d="m10 2 2.5 5 5.5.9-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.9Z"/></svg>{/if}
          <span>{list.name}</span><small>{list.items.length}</small>
        </button>
      {/each}
    </div>
    <button type="button" class="create" disabled={library.lists.length >= maxLists} onclick={() => begin("create")}>
      {@render plus()}{library.lists.length < maxLists ? "New list" : "List limit"}
    </button>
  </div>
  {#if library.ephemeral}<p class="warning" role="status">Storage is unavailable. Changes last only in this tab.</p>{/if}

  <div class="layout">
    <section class="board" aria-labelledby={id + "-name"} bind:this={panel}>
      <header class="board-head">
        <div class="heading">
          <h2 id={id + "-name"}>{active.name}</h2>
          {#if active.id !== "favorites"}
            <button type="button" class="icon" title="Rename list" aria-label="Rename list" onclick={() => begin("rename")}>
              <svg aria-hidden="true" viewBox="0 0 20 20"><path d="m3 13 11-11 4 4L7 17l-5 1Zm9-9 4 4"/></svg>
            </button>
            <button type="button" class="icon" title="Delete list" aria-label="Delete list" onclick={() => begin("delete")}>
              <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M2 5h16m-12 0 1-3h6l1 3M4 5l1 13h10l1-13m-8 3v7m4-7v7"/></svg>
            </button>
          {/if}
        </div>
        <div class="actions">
          <button type="button" class="mobile" onclick={() => search.focus()}>{@render plus()} Symbols</button>
          <button class="subscribe" class:streaming={subscribed} type="button"
            disabled={!subscribed && !hasFeed} onclick={toggleUpdates}>
            <svg aria-hidden="true" viewBox="0 0 20 20">
              {#if subscribed}<path d="M7 4v12m6-12v12" stroke-width="3"/>
              {:else}<path d="M6 6a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M3 3a10 10 0 0 0 0 14M17 3a10 10 0 0 1 0 14"/><circle cx="10" cy="10" r="1.5"/>{/if}
            </svg>
            {subscribed ? "Pause updates" : "Subscribe"}
          </button>
        </div>
      </header>
      <div class="summary" role="status">
        <span>
          {#if subscribed && !hasFeed}Waiting for a matching feed. Pause to stop automatic updates.
          {:else if subscribed}Updates resume when you reopen Lists. Switching lists pauses updates.
          {:else if !active.items.length}Add symbols to enable updates.
          {:else if !hasFeed}Enable a matching market in Feeds to subscribe.
          {:else}Subscribe for updates when this list is open and visible.{/if}
        </span>
        {#if notice}<span class="notice">{notice}
          {#if undone && !added.has(watchId(undone))}<button onclick={() => undone && toggle(undone)}>Undo</button>{/if}
        </span>{/if}
      </div>
      {#if warnings.length}
        <div class="warning" role="status">
          {#each warnings as warning}<p>{warning}</p>{/each}
          <a href="/workspace/integrations">Check feeds</a>
        </div>
      {/if}
      {#if active.items.length}
        {#key active.id}
          <WatchQuotes items={active.items} {quotes} {subscribed} remove={toggle} discover={() => search.focus()}/>
        {/key}
      {:else}
        <div class="empty">
          <svg aria-hidden="true" class="art" viewBox="0 0 560 320" fill="none">
            <defs>
              <linearGradient id={id + "-prism"} x1="0" y1=".7" x2="1" y2=".3">
                <stop stop-color="var(--light-ray)"/><stop offset=".5" stop-color="var(--light-split)"/><stop offset="1" stop-color="var(--light-scatter)"/>
              </linearGradient>
            </defs>
            <g stroke={"url(#" + id + "-prism)"}>
              {#each Array(3) as _, layer}
                <g transform={"translate(0 " + (layer * 43) + ")"}>
                  <path d="M58 112 280 31l222 81-222 81Z" fill={"url(#" + id + "-prism)"} fill-opacity=".08"/>
                  {#each Array(12) as _, row}
                    <path opacity={.8-row*.06} d={"M58 " + (112+row) + "l222 81 222-81"}/>
                  {/each}
                  <path d="M58 112 280 31l222 81" stroke="var(--light-core)" opacity=".62"/>
                </g>
              {/each}
            </g>
            <path d="m280 213 3 19 85 4-85 3-3 20-3-20-85-3 85-4Z" fill="var(--light-core)"/>
          </svg>
          <div>
            <h3>Build your watchlist</h3>
            <p>Choose US stocks and USD crypto pairs in Discover. Keep up to {maxItems} symbols together.</p>
            <button type="button" onclick={() => search.focus()}>{@render magnifier()} Find symbols</button>
          </div>
        </div>
      {/if}
      <footer>
        {#if active.items.length}
          <p>Kraken · 24h range, open at 00:00 UTC. Alpaca · IEX only, daily range and open.</p>
          <p>Prices expire after {maxAge / 1000}s. Expand a row for timestamps and source details.</p>
        {:else}
          <p>Save up to {maxLists} lists on this device. Prices stay in memory.</p>
        {/if}
        {#if active.id === "favorites"}<p>Favorites shares stars with the market desk for supported symbols.</p>{/if}
      </footer>
    </section>

    <section class="discovery" aria-labelledby={id + "-discover"}>
      <header>
        <h2 id={id + "-discover"}>Discover</h2>
        <button class="mobile" onclick={() => panel.scrollIntoView({block:"start"})}>View list · {added.size}</button>
      </header>
      <div class="search">
        <label>
          {@render magnifier()}
          <input type="search" aria-label="Search symbols or names" placeholder="Search symbol or company"
            autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="64"
            bind:this={search} bind:value={query} oninput={editQuery} onkeydown={resultKeys}/>
        </label>
        <div role="group" aria-label="Market filter" class="filters">
          {#each categories as [key, label]}
            <button type="button" aria-pressed={category === key} onclick={() => {category = key; editQuery();}}>{label}</button>
          {/each}
        </div>
        <div class="lookup">
          {#if category !== "stocks"}
            <button type="button" disabled={!$feeds.crypto || !!task} onclick={() => lookup("crypto")}>
              {task?.market === "crypto" ? "Loading…" : !$feeds.crypto ? "Kraken off" : pairs.length ? "Reload USD pairs" : "Load USD pairs"}
            </button>
          {/if}
          {#if category !== "crypto"}
            <button type="button" disabled={!$feeds.stocks || !exact || !!task} onclick={() => lookup("stocks")}>
              {task?.market === "stocks" ? "Checking…" : !$feeds.stocks ? "IEX off" : "Check US ticker"}
            </button>
          {/if}
        </div>
        <p class="help" role="status" class:warn={failed && !!message}>
          {#if message}{message}
          {:else if category === "crypto"}Load Kraken’s USD directory to search more pairs.
          {:else if category === "stocks"}Check an exact ticker on Alpaca IEX to find more stocks.
          {:else}Search locally, load Kraken pairs or check an exact ticker on IEX.{/if}
        </p>
      </div>
      <div class="results-head">
        <small>{results.length.toLocaleString()} {results.length === 1 ? "match" : "matches"}</small>
        <span title={active.name}>To {active.name}</span>
      </div>
      <div class="results" bind:this={resultsHost}>
        {#each batch as item (watchId(item))}
          {@const asset = known.get(watchId(item))}
          {@const saved = added.has(watchId(item))}
          {@const symbol = item.symbol + (item.market === "crypto" ? "/USD" : "")}
          <button type="button" aria-pressed={saved} aria-label={(saved ? "Remove " : "Add ") + symbol + (saved ? " from " : " to ") + active.name}
            onkeydown={resultKeys} onclick={() => toggle(item)}>
            {#if asset}<AssetMark symbol={asset.symbol} size={26}/>
            {:else}<span class="monogram" class:stock={item.market === "stocks"}>{item.symbol.slice(0,2)}</span>{/if}
            <span class="result-name"><b>{symbol}</b><small>{asset?.name ?? (item.market === "stocks" ? "US equity" : "USD spot")} · {item.market === "stocks" ? "IEX" : "Kraken"}</small></span>
            <span class="add">
              {#if saved}<svg aria-hidden="true" viewBox="0 0 20 20"><path d="m3 10 5 5 9-10"/></svg> Added
              {:else}{@render plus()} Add{/if}
            </span>
          </button>
        {:else}
          <div class="none">
            <b>No local matches</b>
            <p>Try another symbol or use an enabled source above.</p>
            <button onclick={() => {query = ""; editQuery(); search.focus();}}>Clear search</button>
          </div>
        {/each}
      </div>
      {#if pages > 1}
        <nav class="pagination" aria-label="Search pages">
          <button disabled={!current} onclick={() => page = current - 1}>Previous</button>
          <span>{current + 1} / {pages}</span>
          <button disabled={current + 1 >= pages} onclick={() => page = current + 1}>Next</button>
        </nav>
      {/if}
    </section>
  </div>
</div>

<dialog bind:this={dialog} aria-labelledby={id + "-dialog"}>
  <form onsubmit={submit}>
    <h2 id={id + "-dialog"}>{mode === "delete" ? "Delete watchlist?" : mode === "rename" ? "Rename watchlist" : "New watchlist"}</h2>
    {#if mode === "delete"}
      <p>Delete “{target?.name}” from this device? Other lists will keep their symbols.</p>
    {:else}
      <label>List name
        <input type="text" required maxlength={maxName} autocomplete="off" bind:this={nameField} bind:value={name}/>
      </label>
    {/if}
    {#if validation}<p class="warn" role="alert">{validation}</p>{/if}
    <div class="actions">
      <button type="button" onclick={() => dialog.close()}>Cancel</button>
      <button type="submit" class:danger={mode === "delete"}>{mode === "delete" ? "Delete list" : mode === "rename" ? "Save name" : "Create list"}</button>
    </div>
  </form>
</dialog>

<style>
  .workspace,dialog {
    --edge:var(--color-border-default);
    --panel:var(--color-surface-1);
    --surface:var(--color-surface-solid);
    --ink:var(--color-text-primary);
    --label:var(--color-text-secondary);
    --muted:var(--color-text-tertiary);
    --accent:var(--color-brand-primary);
    font:13px/1.45 var(--font-sans);
    color:var(--ink);
  }
  .workspace { min-width:0; max-width:1840px; margin:auto; display:grid; grid-template-columns:minmax(0,1fr); gap:var(--studio-gap,12px); padding-bottom:12px; }
  .headline,.sources,.tabs,.lists,.heading,.board-head,.actions,.summary,.notice,.discovery header,.results-head,.filters,.lookup,.pagination,button,a,.search label,.add {
    display:flex; align-items:center; gap:8px;
  }
  .headline,.board-head,.summary,.discovery header,.results-head,.pagination { justify-content:space-between; }
  .headline { flex-wrap:wrap; padding:4px 2px; }
  h1,h2,h3,p { margin:0; }
  h1 { font-size:clamp(22px,2vw,30px); line-height:1.15; letter-spacing:-.045em; font-weight:600; }
  h2,h3 { font-size:17px; line-height:1.28; letter-spacing:-.025em; font-weight:600; overflow-wrap:anywhere; }
  h3 {font-size:clamp(19px,1.7vw,26px);}
  p { color:var(--label); }
  svg:not(.art) { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  button,a {
    flex:none; cursor:pointer; justify-content:center; min-height:32px; padding:5px 11px; color:var(--label); font:500 12px/1.3 var(--font-sans);
    background:var(--surface); text-decoration:none; border:1px solid var(--edge); border-radius:6px;
    transition:color var(--duration-fast),background-color var(--duration-fast),border-color var(--duration-fast);
  }
  button:hover:enabled,a:hover { color:var(--ink); background-color:var(--color-surface-2); border-color:var(--color-border-strong); }
  button:disabled { cursor:default; color:var(--muted); background:var(--panel); }
  .icon { padding:0; width:34px; min-height:34px; }
  .sources a { min-height:34px; font-size:12px; gap:7px; }
  .sources small { font:11px var(--font-mono); color:var(--muted); }
  .sources .on {color:var(--color-chart-secondary);}
  .sources svg:not(.art) { height:13px; width:13px; color:var(--accent); }
  .tabs { overflow:hidden; background:var(--surface); border:1px solid var(--edge); border-radius:9px; padding-right:7px; }
  .lists { position:relative; min-width:0; overflow-x:auto; padding:4px; gap:2px; scrollbar-width:thin; }
  .lists button { min-height:36px; background:none; border-color:transparent; font-size:13px; }
  .lists small,.results-head small,.pagination span { color:var(--muted); font:11px var(--font-mono); }
  .lists span,.results-head span { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; max-width:min(210px,36vw); }
  .lists button[aria-pressed="true"] {
    color:var(--ink);
    background:var(--light-spectrum) bottom / 100% 2px no-repeat,var(--color-brand-primary-soft);
  }
  .lists [aria-pressed="true"] :is(svg,small) { color:var(--accent); }
  .create { margin-left:auto; color:var(--accent); border-color:transparent; background:var(--color-brand-primary-soft); }
  .layout { display:grid; gap:var(--studio-gap,12px); align-items:start; grid-template-columns:minmax(0,1fr) clamp(318px,28%,420px); }
  section,dialog { min-width:0; overflow:hidden; border:1px solid var(--edge); border-radius:10px; background:var(--panel); }
  .board { scroll-margin-top:65px; }
  .board-head {
    display:flex; flex-wrap:wrap; padding:var(--studio-pad,16px) 16px 4px;
    background:radial-gradient(ellipse 54% 130% at 0 0,color-mix(in srgb,var(--light-split) calc(16% * var(--light-power)),transparent),transparent);
  }
  .heading { min-width:0; gap:2px; }
  .heading h2 {margin-right:6px;font-size:19px;}
  .heading .icon {background:none;border-color:transparent;}
  .actions { margin-left:auto; }
  .subscribe,button[type="submit"] { color:var(--surface); background:var(--accent); font-weight:600; border:0; min-height:35px; padding-inline:15px; }
  .subscribe:enabled:hover,button[type="submit"]:hover { color:var(--surface); background:color-mix(in srgb,var(--accent) 85%,var(--ink)); }
  .subscribe:disabled {border:1px solid var(--edge);background:var(--surface);}
  .subscribe.streaming { color:var(--ink); background:var(--surface); border:1px solid var(--color-border-strong); }
  .subscribe.streaming svg { color:var(--color-chart-secondary); }
  .subscribe.streaming:hover { color:var(--ink); background:var(--color-surface-2); }
  .summary { padding:5px 16px 15px; font-size:12px; color:var(--label); flex-wrap:wrap; }
  .notice { color:var(--color-chart-secondary); }
  .notice button,.warning a { min-height:20px; background:none; border:0; color:var(--accent); text-decoration:underline; padding:0 2px; }
  .warning {padding:10px 15px; font-size:12px; color:var(--color-warning); background:var(--surface);border-left:2px solid var(--color-warning);}
  .warning p,.warn { color:var(--color-warning); }
  .warning a {display:inline-flex;margin-top:3px;}
  .empty {
    position:relative; isolation:isolate; overflow:hidden; min-height:clamp(265px,42dvh,500px); display:grid; align-content:center;
    padding:clamp(20px,3.5vw,66px); border-top:1px solid var(--edge); background:var(--surface);
  }
  .art {
    position:absolute; width:66%; height:auto; right:-2%; top:50%; translate:0 -50%; z-index:-1;
    opacity:calc(.84 * var(--light-power));
    background:radial-gradient(ellipse 40% 52%,color-mix(in srgb,var(--light-split) 28%,transparent),transparent);
    mask-image:linear-gradient(90deg,transparent 2%,#000 40%);
  }
  .art g g { animation:float 7s ease-in-out infinite alternate; }
  .art g g:nth-child(2) { animation-delay:-3s; }
  .art g g:nth-child(3) { animation-delay:-6s; }
  @keyframes float { to { translate:0 -8px; } }
  .empty div { max-width:min(46%,305px); }
  .empty p { margin:8px 0 19px; line-height:1.55; }
  .empty button { color:var(--ink); min-height:36px; background:linear-gradient(var(--panel),var(--panel)) padding-box,var(--light-rim) border-box;border-color:transparent; }
  .empty button svg {color:var(--color-chart-secondary);}
  footer { color:var(--muted); padding:14px 16px; border-top:1px solid var(--edge); }
  footer p { color:inherit; font-size:11px; line-height:1.7; }
  .discovery header { padding:16px 15px 13px; }
  .search { padding:0 14px 12px; display:grid; gap:10px; }
  .search label { padding:0 10px; background:var(--surface); border-radius:6px; border:1px solid var(--color-border-strong); color:var(--color-chart-secondary); }
  .search label:focus-within { border-color:var(--accent);box-shadow:0 0 0 2px var(--color-brand-primary-soft); }
  .search input { min-width:0; flex:1; height:38px; padding:0; font:13px var(--font-sans); color:var(--ink); background:none; border:0; outline:none; scroll-margin:170px; }
  .search input:focus {box-shadow:none;}
  .search input::placeholder { color:var(--muted); opacity:1; }
  .filters { border:1px solid var(--edge); border-radius:6px; padding:3px; gap:3px; background:var(--surface); }
  .filters button,.lookup button { min-width:0; flex:1; padding:4px 2px; }
  .filters button {border-color:transparent;min-height:27px;}
  .filters button[aria-pressed="true"] { background:var(--color-brand-primary-soft); color:var(--ink); }
  .lookup button:enabled { color:var(--accent); }
  .help { font-size:12px; line-height:1.4; }
  .results-head { padding:9px 15px; border-block:1px solid var(--edge); font-size:11px; color:var(--label); background:var(--surface); }
  .results-head span { max-width:65%; }
  .results button { justify-content:start; text-align:left; gap:10px; width:100%; padding:6px 15px; border:0; border-bottom:1px solid var(--edge); border-radius:0; background:none; min-height:var(--studio-watch,49px); }
  .results button:focus-visible {outline-offset:-3px;}
  .results button:last-child {border:0;}
  .results button :global(svg) { flex:none; }
  .monogram { display:grid;place-items:center;border-radius:50%;width:26px;height:26px;flex:none; font:600 11px var(--font-mono);
    color:var(--ink); background:color-mix(in srgb,var(--light-ray) 12%,var(--surface)); border:1px solid var(--color-border-strong); }
  .stock { border-radius:7px; background:var(--color-brand-primary-soft); }
  .result-name {display:grid;gap:1px; min-width:0;}
  b { font-weight:600; font-size:13px; color:var(--ink);overflow-wrap:anywhere; }
  .result-name small { font:11px var(--font-sans); color:var(--label); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .add { margin-left:auto; gap:5px; color:var(--accent); }
  [aria-pressed="true"] .add {color:var(--color-chart-secondary);}
  .none { display:grid; gap:7px; text-align:center; padding:32px 15px; }
  .none button { justify-content:center; color:var(--accent); }
  .pagination {padding:9px 11px; border-top:1px solid var(--edge);}
  dialog { width:min(370px,calc(100vw - 26px)); padding:20px; overflow:auto; box-shadow:0 22px 100px #0008; }
  dialog::backdrop { background:color-mix(in srgb,var(--color-surface-0) 76%,transparent); }
  form {display:grid;gap:16px;}
  form p {overflow-wrap:anywhere;}
  form label { display:grid; gap:6px; color:var(--label); }
  form input { padding:9px; min-width:0; width:100%; }
  button[type="submit"].danger {background:var(--color-down);color:var(--surface);}
  .mobile {display:none;}
  :global(:root[data-motion="reduce"]) .art g g {animation:none;}
  :global(:root[data-glow="off"]) .art {display:none;}
  :global(:root[data-glow="off"]) .empty div {max-width:410px;}
  @media(prefers-reduced-motion:reduce){ .art g g {animation:none;} }
  @media(max-width:950px) {
    .layout {grid-template-columns:minmax(0,1fr);}
    .mobile {display:flex;}
    .empty {min-height:215px;}
    .art {max-height:240px;}
    .search {grid-template-columns:minmax(0,1fr) minmax(0,1fr);}
    .results {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}
  }
  @media(max-width:640px) {
    .sources {gap:4px;}
    .sources a { font-size:11px; gap:6px; padding-inline:7px; }
    .search,.results {grid-template-columns:minmax(0,1fr);}
    .board-head {padding:12px 11px 5px;}
    .summary {padding:5px 11px 12px;}
    .art {width:75%;right:-12%;mask-image:linear-gradient(90deg,transparent 12%,#000 63%);}
    .empty div {max-width:65%;}
    .lists span {max-width:30vw;}
    .lists button {padding-inline:7px;}
    .tabs {gap:3px;}
    .tabs button {font-size:12px;}
    .heading h2 {font-size:16px;}
    .actions {gap:4px;}
    .actions button {padding-inline:8px;gap:4px;}
    .search input,form input {font-size:16px;}
  }
  @media(max-width:430px) {
    .actions {margin-left:0;}
    .board-head .actions,.sources {width:100%;}
    .sources a,.board-head .actions button {flex:1;}
    .empty {padding:16px;min-height:186px;}
    .empty p {font-size:12px;margin:6px 0 10px;}
    .empty h3 {font-size:17px;}
  }
  @media(max-width:360px) {
    .sources svg {display:none;}
    .tabs {padding-right:2px;}
    .tabs button {padding-inline:4px;}
    .lists span {max-width:25vw;}
  }
  @media(pointer:coarse) { .filters button,.lookup button,button,a {min-height:38px;} }
</style>
