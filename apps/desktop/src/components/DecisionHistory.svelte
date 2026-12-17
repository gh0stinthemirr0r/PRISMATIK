<script lang="ts">
  import { stamp } from "$lib/markets";
  import { dollars, fillPrice, paperNames, type PaperSource } from "$lib/paper";
  import type { Opportunity, PerformanceRow, RoundTrip } from "$lib/paperPerformance";

  let { trades, opportunities, root }: {
    trades: RoundTrip[]; opportunities: Opportunity[]; root: string;
  } = $props();

  const id = $props.id();
  const tabs = ["Closed trades", "Declined tickets"];
  const size = 8;
  let active = $state(0);
  let source = $state<PaperSource | "all">("all");
  let page = $state(0);
  let tablist: HTMLDivElement;
  const closed = $derived(source === "all" ? trades : trades.filter(t => t.entry.source === source));
  const declines = $derived(source === "all" ? opportunities : opportunities.filter(o => o.decline.source === source));
  const distinct = $derived.by(() => {
    const ids = new Set<string>();
    let matched = 0, earlier = 0, later = 0, unavailable = 0;
    for (const item of declines) {
      if (item.fill) { matched++; ids.add(item.fill.id); }
      if (item.status === "legacy") unavailable++;
      if (item.advantagePct !== null && item.advantagePct > 0) earlier++;
      if (item.advantagePct !== null && item.advantagePct < 0) later++;
    }
    return { matched, fills: ids.size, earlier, later, equal: matched - earlier - later,
      unavailable, unresolved: declines.length - unavailable - matched };
  });
  const rows = $derived(active ? declines : closed);
  const total = $derived(rows.length);
  const pages = $derived(Math.max(1, Math.ceil(total / size)));
  const offset = $derived(Math.min(page, pages - 1) * size);
  // Slice before reversing. Ledger order remains authoritative across clock changes.
  const visible = $derived(rows.slice(Math.max(0, total - offset - size), total - offset).reverse());
  const first = $derived(active ? declines[0]?.decline.id : closed[0]?.exit.id);
  const last = $derived(active ? declines.at(-1)?.decline.id : closed.at(-1)?.exit.id);
  $effect(() => {
    void root; void active; void source; void first; void last; void total;
    page = 0;
  });

  function keys(event: KeyboardEvent) {
    if (event.key === "Home") active = 0;
    else if (event.key === "End") active = tabs.length - 1;
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft") active = 1 - active;
    else return;
    event.preventDefault();
    tablist.querySelectorAll("button")[active].focus();
  }

  const method = (row: PerformanceRow) => row.source === "openai" ? "OpenAI" : "Defined rules";
  const signed = (cents: number) => (cents > 0 ? "+" : "") + dollars(cents);
  function percent(value: number) {
    if (value === 0) return "0.00%";
    const magnitude = Math.abs(value);
    return (value > 0 ? "+" : "−") + (magnitude < .005 ? magnitude.toPrecision(2) : magnitude.toFixed(2)) + "%";
  }
  function delay(ms: number) {
    if (ms < 0) return "Clock changed";
    if (ms < 1000) return ms + " ms";
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return seconds + "s";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + "m " + seconds % 60 + "s";
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + "h " + minutes % 60 + "m";
    return Math.floor(hours / 24) + "d " + hours % 24 + "h";
  }
</script>

{#snippet receipt(label: string, row: PerformanceRow)}
  {@const filled = row.status === "filled"}
  {@const price = filled ? row.priceMicros : row.alternativeMicros}
  <article>
    <h3>{label} · {row.symbol} {row.side}</h3>
    <dl>
      <dt>Recorded</dt><dd><time datetime={new Date(row.at).toISOString()}>{stamp(row.at)}</time></dd>
      <dt>Method</dt><dd>{method(row)} · {paperNames[row.rule]} · {row.interval}m</dd>
      {#if row.source === "openai"}<dt>Model</dt><dd>{row.model ?? "Unavailable"}</dd>{/if}
      <dt>{filled ? "Fill price" : "Preview price"}</dt><dd>{price === undefined ? "Unavailable" : fillPrice(price)}</dd>
      {#if filled}
        <dt>Gross value</dt><dd>{dollars(row.amountCents)}</dd>
        <dt>Fee</dt><dd>{dollars(row.feeCents)}</dd>
        <dt>{row.side === "buy" ? "Entry cost" : "Net proceeds"}</dt>
        <dd>{dollars(row.amountCents + (row.side === "buy" ? row.feeCents : -row.feeCents))}</dd>
      {/if}
      <dt>Receipt ID</dt><dd class="hash">{row.id}</dd>
    </dl>
  </article>
{/snippet}

<section class="history" aria-label="Paper decision history">
  <header>
    <div class="tabs" role="tablist" aria-label="Decision history" bind:this={tablist}>
      {#each tabs as label, index}
        <button type="button" role="tab" id={id + "-tab-" + index} aria-selected={active === index}
          tabindex={active === index ? 0 : -1} aria-controls={id + "-panel-" + index}
          onkeydown={keys} onclick={() => active = index}>
          {label} <span>{index ? declines.length : closed.length}</span>
        </button>
      {/each}
    </div>
    <label>{active ? "Declined source" : "Entry source"}
      <select bind:value={source}>
        <option value="all">All</option>
        <option value="logic">Defined rules</option>
        <option value="openai">OpenAI</option>
      </select>
    </label>
  </header>

  {#each tabs as _, index}
    <div role="tabpanel" hidden={active !== index} id={id + "-panel-" + index} aria-labelledby={id + "-tab-" + index}>
      {#if active === index}
        {#if !total}
          <div class="empty" role="status">
            <strong>{active ? "No declined tickets in this view" : "No closed trades in this view"}</strong>
            {#if source !== "all" && (active ? opportunities.length : trades.length)}
              <button type="button" onclick={() => source = "all"}>Show all sources</button>
            {:else if active}
              <p>Choose Decline on a paper ticket to record its simulated preview price. Closing the review skips recording.</p>
            {:else}
              <p>Fill a paper buy and then a full sell for the same symbol to see the net result after fees.</p>
            {/if}
          </div>
        {:else}
          {#if active}
            <div class="guide">
              <strong>{distinct.matched} matched · {distinct.fills} distinct {distinct.fills === 1 ? "fill" : "fills"}</strong>
              <p>Better price at preview {distinct.earlier} · Better price later {distinct.later} · Equal {distinct.equal} · Unresolved {distinct.unresolved} · Unavailable {distinct.unavailable}</p>
              <p>Each preview is compared with the first later fill for the same symbol and side. Multiple declines can share a fill. A positive gap means the earlier simulated price was better before fees.</p>
            </div>
          {/if}
          <div class="grid labels" aria-hidden="true">
            <span>Instrument</span><span>{active ? "Declined" : "Closed"} · UTC</span>
            <span>{active ? "Declined source" : "Entry source"}</span>
            <span>{active ? "Preview" : "Entry cost"}</span>
            <span>{active ? "Later fill" : "Net P&L"}</span>
            <span>{active ? "Timing gap" : "Return"}</span>
          </div>
          {#each visible as item ("entry" in item ? item.exit.id : item.decline.id)}
            {@const row = "entry" in item ? item.entry : item.decline}
            {@const at = "entry" in item ? item.exit.at : item.decline.at}
            <details>
              <summary class="grid">
                <span class="identity"><b>{row.symbol}</b>
                  {#if "mixedExit" in item}
                    {#if item.mixedExit}<small class="mixed">Mixed exit</small>{/if}
                  {:else}<small class="side">{row.side}</small>{/if}
                </span>
                <time datetime={new Date(at).toISOString()} title={stamp(at)}><small class="mobile">{active ? "Declined" : "Closed"} · UTC</small>{stamp(at).slice(0, 16)}</time>
                <span class="source"><small class="mobile">{active ? "Declined" : "Entry"} source</small><b>{method(row)}</b><small>{paperNames[row.rule]}</small></span>
                {#if "entry" in item}
                  <span><small class="mobile">Entry cost</small>{dollars(item.costCents)}</span>
                  <span class:up={item.netCents > 0} class:down={item.netCents < 0}>
                    <small class="mobile">Net P&amp;L</small>{signed(item.netCents)}
                  </span>
                  <span class:up={item.returnPct > 0} class:down={item.returnPct < 0}>
                    <small class="mobile">Return</small>{percent(item.returnPct)}
                  </span>
                {:else}
                  <span><small class="mobile">Preview</small>{row.alternativeMicros === undefined ? "—" : fillPrice(row.alternativeMicros)}</span>
                  <span><small class="mobile">Later fill</small>
                    {#if item.fill}{fillPrice(item.fill.priceMicros)}<small>{delay(item.fill.at - at)} later</small>{:else}—{/if}
                  </span>
                  <span class="gap"><small class="mobile">Timing gap</small>
                    {item.advantagePct !== null ? percent(item.advantagePct) : item.status === "legacy" ? "Unavailable" : "Unresolved"}
                  </span>
                {/if}
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" /></svg>
              </summary>
              <div class="expanded">
                {#if "entry" in item}
                  <p>{item.exit.at < item.entry.at ? "Clock changed" : "Held for " + delay(item.exit.at - item.entry.at)} · {dollars(item.feesCents)} total fees.
                    {#if item.mixedExit}The exit used a different source, rule or model. Results are grouped by entry.{/if}
                  </p>
                  {@render receipt("Entry", item.entry)}
                  {@render receipt("Exit", item.exit)}
                {:else}
                  {@render receipt("Declined", item.decline)}
                  {#if item.fill && item.advantagePct !== null}
                    <p>{delay(item.fill.at - at)} between decisions.
                      {item.advantagePct === 0 ? "Both prices were equal." : item.advantagePct > 0 ? "The earlier preview was more favorable." : "The later fill was more favorable."}
                      The gap compares unit prices before fees and excludes any profit or loss.
                    </p>
                    {@render receipt("First later fill", item.fill)}
                  {:else}
                    <article>
                      <h3>{item.status === "legacy" ? "Preview unavailable" : "Unresolved"}</h3>
                      <p>{item.status === "legacy" ? "This older receipt did not store a simulated preview price." : "There is no eligible later fill for this symbol and side with a later timestamp."}</p>
                    </article>
                  {/if}
                {/if}
              </div>
            </details>
          {/each}
          <footer>
            <span role="status">{offset + 1}–{Math.min(total, offset + size)} of {total} · Newest first</span>
            {#if pages > 1}
              <div class="pager">
                <button type="button" disabled={!offset} onclick={() => page--}>Previous</button>
                <span>Page {Math.floor(offset / size) + 1} of {pages}</span>
                <button type="button" disabled={offset + size >= total} onclick={() => page++}>Next</button>
              </div>
            {/if}
          </footer>
        {/if}
      {/if}
    </div>
  {/each}
</section>

<style>
  .history {
    --edge: 1px solid var(--color-border-default);
    --muted: var(--color-text-tertiary);
    --accent: var(--color-brand-primary);
    container-type: inline-size;
    width: 100%;
    min-width: 0;
    overflow: clip;
    color: var(--color-text-primary);
    background: var(--color-surface-1);
    border: var(--edge);
    border-radius: 9px;
    font: 13px/1.5 var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  header, footer, label, .tabs, .pager, .tabs button {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  header, footer {
    justify-content: space-between;
    flex-wrap: wrap;
    padding: 0 16px;
  }
  header { border-bottom: var(--edge); }
  .tabs { gap: 18px; }
  button, select {
    font: 500 12px var(--font-sans);
    color: var(--color-text-secondary);
    background: var(--color-surface-2);
    padding: 6px 10px;
    min-height: 32px;
    border: var(--edge);
    border-radius: 5px;
    cursor: pointer;
  }
  button:disabled { color: var(--muted); cursor: default; background: transparent; }
  button:hover:enabled, select:hover { color: var(--accent); border-color: var(--accent); }
  button:focus-visible, select:focus-visible, summary:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .tabs button {
    min-height: 48px;
    padding: 7px 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    font: 600 13px var(--font-sans);
    gap: 7px;
  }
  .tabs span {
    padding: 2px 6px;
    background: var(--color-surface-2);
    font: 500 11px var(--font-mono);
    border-radius: 4px;
  }
  .tabs button[aria-selected="true"] { color: var(--accent); box-shadow: inset 0 -2px currentColor; }
  .tabs button[aria-selected="true"] span { background: var(--color-brand-primary-soft); }
  label, footer { font: 11px/1.4 var(--font-mono); color: var(--muted); }
  footer { padding-block: 10px; border-top: var(--edge); }
  .empty, .guide { display: grid; gap: 4px; padding: 14px 16px; justify-items: start; }
  .empty button { margin-top: 6px; }
  p { margin: 0; color: var(--color-text-secondary); }
  .guide { border-bottom: var(--edge); font-size: 12px; }
  .guide strong, .gap { color: var(--color-chart-secondary); }
  .grid {
    display: grid;
    grid-template-columns: .85fr 1.25fr 1.2fr repeat(3, 1fr) 15px;
    align-items: center;
    padding: 11px 16px;
    gap: 10px;
    text-align: right;
    overflow-wrap: anywhere;
    font: 500 12px/1.5 var(--font-mono);
  }
  .grid > :nth-child(-n+3) { text-align: left; }
  .labels {
    padding-block: 8px;
    text-transform: uppercase;
    font-size: 10px;
    letter-spacing: .06em;
    color: var(--muted);
    background: var(--color-surface-2);
  }
  details { border-top: var(--edge); }
  summary { cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary:hover, details[open] summary { background: var(--color-brand-primary-soft); }
  summary svg { fill: none; stroke: var(--muted); stroke-width: 1.5; }
  details[open] svg { transform: rotate(180deg); stroke: var(--accent); }
  .source b { font: 600 13px var(--font-sans); }
  .identity b { font-size: 13px; }
  time { color: var(--color-text-secondary); }
  small { display: block; color: var(--muted); font: 11px/1.5 var(--font-sans); }
  .side { text-transform: uppercase; }
  .mixed { color: var(--color-warning); }
  .up { color: var(--color-up); }
  .down { color: var(--color-down); }
  .mobile { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); }
  .expanded {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 24px;
    padding: 14px 16px 16px;
    font-size: 12px;
    background: var(--color-surface-2);
  }
  .expanded > p { grid-column: 1 / -1; grid-row: 1; }
  h3 { font-size: 13px; font-weight: 600; margin: 0 0 6px; }
  dl { display: grid; gap: 5px 10px; grid-template-columns: auto minmax(0, 1fr); margin: 0; }
  dt { color: var(--muted); }
  dd { margin: 0; font: 11px/1.6 var(--font-mono); text-align: right; overflow-wrap: anywhere; }
  .hash { color: var(--color-text-secondary); user-select: all; }
  @container (max-width: 780px) {
    .labels { display: none; }
    summary.grid { grid-template-columns: repeat(3, minmax(0, 1fr)) 15px; text-align: left; align-items: start; }
    summary svg { grid-area: 1 / 4 / 3 / 5; align-self: center; }
    .mobile { position: static; width: auto; height: auto; clip-path: none; }
    .expanded { grid-template-columns: minmax(0, 1fr); }
    article + article { border-top: var(--edge); padding-top: 12px; }
  }
  @container (max-width: 565px) {
    header, footer, .expanded, .empty, .guide, summary.grid { padding-inline: 11px; }
    .tabs, label, .pager { width: 100%; justify-content: space-between; gap: 6px; }
    .tabs button { font-size: 12px; gap: 4px; }
    .tabs span { padding-inline: 4px; }
    header { padding-bottom: 10px; }
    summary.grid { gap: 9px 6px; font-size: 11px; }
    .source b { font-size: 12px; }
    .pager button, select { min-height: 36px; }
  }
</style>
