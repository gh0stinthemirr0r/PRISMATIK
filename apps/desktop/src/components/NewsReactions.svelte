<script lang="ts">
  import {sessionBars} from "$lib/references";
  import NewsReliability from "./NewsReliability.svelte";
  import { sourceLabel, type Source, type SourceEvent } from "$lib/newsSources";
  import { formatReading } from "$lib/feedPolicy";
  import { topics, type NewsId } from "$lib/context";
  import { percent, stamp, usd, type Snapshot } from "$lib/markets";
  import {
    horizons, maxPriceBytes, maxPriceFiles, priceFile, reactions, sourceReactions, sectorEtfs,
    type Cohort, type Horizon, type NewsEvent, type Prices,
  } from "$lib/newsReactions";
  import AssetMark from "./AssetMark.svelte";

  let { snapshots, now, topic, events = [], comparison }: {
    snapshots: Snapshot[]; now: number; topic: NewsId; events?: NewsEvent[]; comparison?: {anchor:Source;events:SourceEvent[];replay:boolean};
  } = $props();
  const groups = [
    { name: "Digital assets", symbols: ["BTC","ETH","SOL","LINK","AVAX"] },
    { name: "US market ETFs", symbols: ["SPY","QQQ"] },
    { name: "US sector ETFs · File only", symbols: sectorEtfs.map(s => s.symbol) },
    { name: "US company proxies", symbols: ["AAPL","MSFT","NVDA","TSLA"] },
  ];
  const labels: Record<string, string> = {
    AAPL: "Devices", MSFT: "Software", NVDA: "Chips", TSLA: "EVs",
    SPY: "S&P 500", QQQ: "Nasdaq 100",
    ...Object.fromEntries(sectorEtfs.map(s => [s.symbol, s.name])),
  };
  let horizon = $state<Horizon>(60);
  let cohort = $state<Cohort>("all");
  let symbol = $state("");
  let picked = $state(0);
  let local = $state.raw<{ prices: Prices[]; at: number }>();
  let loading = $state(false);
  let error = $state("");
  let generation = 0;
  const cutoff = $derived(local ? Math.min(now, local.at) : now);
  const report = $derived(comparison
    ? sourceReactions(local || comparison.replay ? [] : snapshots, comparison.events, comparison.anchor, cutoff, horizon,
        local?.prices ?? (comparison.replay ? [] : undefined),sessionBars)
    : reactions(local ? [] : snapshots, events, topic, cutoff, horizon, cohort, local?.prices));
  const available = $derived(report.rows.filter(r => r.stats.count));
  const rows = $derived(groups.map(g => ({
    name: g.name, rows: g.symbols.flatMap(id => available.filter(r => r.asset.symbol === id)),
  })));
  const missing = $derived.by(() => {
    const reasons = new Map<string, string[]>();
    for (const r of report.rows) {
      if (r.stats.count) continue;
      const reason = r.issue || (!report.events ? "Awaiting observations" : r.skipped.pending ? "Awaiting closes"
        : r.skipped.gaps ? "Missing bars" : r.skipped.outside ? "Outside session" : "Overlapping windows");
      if (!reasons.has(reason)) reasons.set(reason, []);
      reasons.get(reason)!.push(r.asset.symbol);
    }
    return [...reasons];
  });
  const selected = $derived(available.find(r => r.asset.symbol === symbol)
    ?? available.find(r => r.asset.symbol === (topic === "gdelt" ? "BTC" : "SPY")) ?? available.at(0));
  const reliability = $derived((selected?.samples??[]).flatMap(s=>{
    const e=s.event;
    if(!("activity" in e)||e.activity==="unknown")return [];
    return [{observedAt:e.observedAt, resolvedAt:s.after.observedAt,move:s.after.change,
      before:s.before && s.before.observedAt<=e.observedAt?s.before.change:undefined,confirmed:e.activity==="multiple"}];
  }));
  const index = $derived.by(() => {
    if (!selected) return -1;
    const chosen = selected.samples.findIndex(s => s.event.at === picked);
    return chosen < 0 ? selected.samples.length - 1 : chosen;
  });
  const current = $derived(selected?.samples[index]);
  const first = $derived(Math.min(Math.max(0, (selected?.stats.count ?? 0) - 24), Math.max(0, index - 12)));
  const visible = $derived(selected?.samples.slice(first, first + 24) ?? []);
  const scale = $derived(Math.max(.000001, ...available.map(r => Math.abs(r.stats.average!))));
  const extent = $derived(Math.max(.000001, ...visible.map(s => Math.abs(s.after.change))));
  const pairScale = $derived(Math.max(.000001, Math.abs(selected?.stats.before ?? 0), Math.abs(selected?.stats.after ?? 0)));
  const color = (x: number) => x > 0 ? "var(--color-up)" : x < 0 ? "var(--color-down)" : "var(--color-text-secondary)";
  const points = (v: number) => (v > 0 ? "+" : "") + v.toFixed(2) + " pp";

  function reset() {
    generation++;
    local = undefined;
    error = "";
    loading = false;
    picked = 0;
  }
  async function inspect(files: File[]) {
    if (!files.length) return;
    const request = ++generation;
    error = "";
    loading = true;
    try {
      if (files.length > maxPriceFiles || files.some(f => f.size > maxPriceBytes)) {
        throw Error("Choose up to " + maxPriceFiles + " files, each no larger than 2 MiB.");
      }
      const prices: Prices[] = [];
      const at = Date.now();
      for (const file of files) {
        const data = await priceFile(await file.arrayBuffer(), at);
        if (request !== generation) return;
        if (prices.some(p => p.symbol === data.symbol)) throw Error("Choose only one file per symbol.");
        prices.push(data);
      }
      local = { prices, at };
      picked = 0;
    } catch (e) {
      if (request === generation) error = e instanceof Error ? e.message : "Unable to inspect price files.";
    } finally {
      if (request === generation) loading = false;
    }
  }
</script>

{#snippet mark(id: string, size: number)}
  {#if sectorEtfs.some(s => s.symbol === id)}
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" fill="var(--aqua)">
      <path d="M11 1a8 8 0 0 1 8 8h-8Z"/>
      <path d="M9 3a8 8 0 1 0 8 8H9Z" fill="none" stroke="currentColor" stroke-width="1.4"/>
    </svg>
  {:else}
    <AssetMark symbol={id} {size}/>
  {/if}
{/snippet}

{#snippet diverging(value: number, max: number)}
  <span class="track" aria-hidden="true">
    <i style:left={50 + Math.min(0, value) / max * 50 + "%"}
      style:width={Math.abs(value) / max * 50 + "%"} style:background={color(value)}></i>
  </span>
{/snippet}

<section aria-label="Cross-market news reactions">
  <header>
    <div>
      <small class="kicker">{comparison?sourceLabel(comparison.anchor):topics[topic].metric} · {local ? "Local prices" : comparison?.replay ? "File prices required" : "Market sweep"}</small>
      <h3>Cross-market reactions</h3>
    </div>
    <div class="controls">
      {#if !comparison}
      <select aria-label="Coverage group" bind:value={cohort} onchange={() => picked = 0}>
        <option value="all">All coverage</option>
        <option value="elevated">Elevated ≥2×</option>
        <option value="ordinary">Ordinary &lt;2×</option>
      </select>
      {/if}
      <div class="switch" role="group" aria-label="Reaction horizon">
        {#each horizons as minutes}
          <button type="button" aria-pressed={horizon === minutes} onclick={() => { horizon = minutes; picked = 0; }}>
            {minutes}m
          </button>
        {/each}
      </div>
    </div>
  </header>
  <p>Price changes from the first full bar after receipt. These observations describe timing alone. They cannot establish causation or predict returns.</p>
  {#if local}
    <div class="notice">
      <span>Local prices · {local.prices.length} files · Unverified · Cutoff {stamp(cutoff)}</span>
      <button type="button" onclick={reset}>{comparison?.replay?"Clear prices":"Clear and use sweep"}</button>
    </div>
  {/if}
  {#if available.length && selected && current}
    {@const stats = selected.stats}
    {@const id = selected.asset.symbol}
    <div class="body">
      <div class="matrix">
        <div class="line headings"><span>Proxy</span><span>n</span><span>Mean after</span><span>vs ref.</span></div>
        {#each rows as group}
          {#if group.rows.length}
            <small class="group">{group.name}</small>
            {#each group.rows as row (row.asset.symbol)}
              {@const id = row.asset.symbol}
              {@const avg = row.stats.average!}
              <button type="button" class="line instrument" aria-pressed={selected.asset.symbol === id}
                title={row.asset.name} aria-label={id + ", " + row.asset.name + ", " + row.stats.count + " windows, mean after " + percent(avg)}
                onclick={() => { symbol = id; picked = 0; }}>
                <span class="ticker">{@render mark(id, 17)}<b>{id}</b>
                  {#if labels[id]}<span class="label">{labels[id]}</span>{/if}
                </span>
                <span>{row.stats.count}</span>
                <span class="change">{@render diverging(avg, scale)}<b style:color={color(avg)}>{percent(avg)}</b></span>
                <span>{id === row.benchmark ? "Ref." : row.stats.excess === null ? "—" : points(row.stats.excess)}</span>
              </button>
            {/each}
          {/if}
        {/each}
        <p>{available.length} proxies · {report.events} events · BTC and SPY are the respective crypto and US references. Differences use matched windows in percentage points.</p>
      </div>
      <article>
        <div class="lineup">
          {@render mark(id, 22)}<h4>{id} · {selected.asset.name}</h4>
          <small>{selected.interval}m bars</small>
        </div>
        <div class="summary">
          <div><small>Mean after</small><strong style:color={color(stats.average!)}>{percent(stats.average!)}</strong></div>
          <div><small>Median</small><strong>{percent(stats.median!)}</strong></div>
          <div><small>Positive</small><strong>{stats.up} / {stats.count}</strong></div>
        </div>
        {#if id !== selected.benchmark}
          <p>vs {selected.benchmark} · {stats.excess === null ? "No matching windows" : points(stats.excess) + " across " + stats.matched + " matching windows"}</p>
        {/if}
        {#if stats.paired}
          <small class="group">Paired means · {stats.paired} windows</small>
          {#each [["Before", stats.before!], ["After", stats.after!]] as pair}
            {@const value = Number(pair[1])}
            <div class="paired"><span>{pair[0]}</span>{@render diverging(value, pairScale)}
              <b style:color={color(value)}>{percent(value)}</b>
            </div>
          {/each}
        {:else}
          <p>No disjoint {horizon}m pre-event window. The forward sample stands alone.</p>
        {/if}
        <div class="lineup timeline">
          <small>After · {index + 1} of {stats.count}</small>
          <button type="button" aria-label="Earlier observation" disabled={index === 0}
            onclick={() => picked = selected!.samples[index - 1].event.at}>←</button>
          <button type="button" aria-label="Later observation" disabled={index === stats.count - 1}
            onclick={() => picked = selected!.samples[index + 1].event.at}>→</button>
        </div>
        <div class="plot" role="group" aria-label="Forward price changes in observation order">
          {#each visible as sample, i (sample.event.at)}
            {@const move = sample.after.change}
            <button type="button" class="bar" aria-pressed={first + i === index}
              aria-label={stamp(sample.event.observedAt) + " price change " + percent(move)}
              title={stamp(sample.event.observedAt) + " · " + percent(move)}
              onclick={() => picked = sample.event.at}>
              <i style:height={Math.abs(move) / extent * 46 + "%"} style:background={color(move)}
                style:bottom={50 + Math.min(0, move) / extent * 46 + "%"}></i>
            </button>
          {/each}
        </div>
        <div class="event">
          <b>{stamp(current.event.observedAt)}</b>
          <b style:color={color(current.after.change)}>{percent(current.after.change)}</b>
        </div>
        <p>{#if "anchor" in current.event}
            {formatReading(current.event.anchor.reading)} · {current.event.activity==="multiple"?"Other activity":current.event.activity==="single"?"Observed quiet":"No comparison"}
          {:else}{current.event.ratio.toFixed(2)}× coverage{current.event.tone !== undefined ? " · Tone " + current.event.tone.toFixed(2) : ""}{/if}
          · {usd(current.after.open)} → {usd(current.after.close)}</p>
        <details>
          <summary>Times and evidence</summary>
          <p>Source period {stamp(current.event.at)} · Event observed {stamp(current.event.observedAt)}</p>
          {#if "anchor" in current.event}
            {#each current.event.peers as peer}
              <code>{sourceLabel(peer.reading.provider)} · {stamp(peer.reading.observedAt)} · {formatReading(peer.reading)} · {peer.reading.hash}</code>
            {/each}
          {:else if current.event.momentum !== undefined}
            <p>Coverage momentum {current.event.momentum > 0 ? "+" : ""}{current.event.momentum.toFixed(2)} bp</p>
          {/if}
          {#if current.before}
            <p>Before {stamp(current.before.start)} → {stamp(current.before.end)} · {percent(current.before.change)}</p>
          {/if}
          <p>After {stamp(current.after.start)} → {stamp(current.after.end)} · Bars received {stamp(current.after.observedAt)}</p>
          <code>News digest {current.event.hash}</code>
          {#if "toneHash" in current.event && current.event.toneHash}<code>Tone digest {current.event.toneHash}</code>{/if}
          <code>{id} {local ? "file SHA-256" : "bars digest"} {current.after.hashes?.join(" · ")??selected.hash}</code>
          {#if current.before?.hashes}<code>Earlier bars · {current.before.hashes.join(" · ")}</code>{/if}
          {#if current.benchmark}
            <p>{selected.benchmark} {percent(current.benchmark.change)} · Difference {points(current.benchmark.excess)}</p>
            <code>{selected.benchmark} {local ? "file SHA-256" : "bars digest"} {current.benchmark.hash}</code>
          {/if}
        </details>
        <small class="skips">Skipped · {selected.skipped.pending} pending · {selected.skipped.gaps} missing · {selected.skipped.overlap} overlap · {selected.skipped.outside} outside session</small>
      </article>
    </div>
  {:else}
    <div class="empty">
      <svg width="33" height="33" viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r="13"/><circle cx="16" cy="16" r="7" opacity=".5"/>
        <path d="M16 3v13l8 4M2 16h4m20 0h4M16 26v4"/>
      </svg>
      <div>
        <h4>{report.events ? "No completed " + horizon + "m windows" : report.total ? "No observations in this group" : "Waiting for observed news"}</h4>
        <p>{!report.events ? report.total ? "Choose another coverage group." : "Select a topic with observed coverage. A first comparison needs a receipt time and subsequent price bars."
          : comparison?.replay&&!local ? "Load authorized price bars below to compare these local events."
          : local ? "Check that the file covers the observed date and the entire forward interval."
          : report.pending ? "The earliest possible window is shown below. It needs an uninterrupted series of completed bars."
          : "Keep a price feed active or load local bars covering the event. Each window needs consecutive completed bars."}</p>
      </div>
      {#if !local}<a href="/workspace/integrations">Manage feeds ↗</a>{/if}
    </div>
    {#if report.pending}
      <div class="schedule">
        <div><small>Event observed</small><b>{stamp(report.pending.received)}</b></div>
        <div><small>First eligible open</small><b>{stamp(report.pending.start)}</b></div>
        <div><small>Required close · +{horizon}m</small><b>{stamp(report.pending.end)}</b></div>
      </div>
    {/if}
  {/if}
  {#if missing.length}
    <div class="missing">
      {#each missing as [reason, symbols]}<small><b>{reason}</b> · {symbols.join(" · ")}</small>{/each}
    </div>
  {/if}
  {#if comparison}
    <NewsReliability observations={reliability} {horizon} symbol={selected?.asset.symbol??(topic==="gdelt"?"BTC":"SPY")}/>
    <p>Scoring requires an observed comparison feed and pre-event prices already received at the event. Later snapshots can describe reactions but cannot supply a historical price baseline.</p>
  {/if}
  <details class="foot">
    <summary>Compare authorized local prices · Includes 11 US sector ETFs</summary>
    <p>Choose one UTF-8 JSON array per symbol, up to {maxPriceFiles} files at once. Each file may contain up to 10,000 bars and 2 MiB. The selected files replace sweep prices here only. Files stay in this tab.</p>
    <p>Use watchlist symbols or the file-only sector ETFs below. Include a SPY file in the same selection for US benchmarks.</p>
    <div class="sectors">
      {#each sectorEtfs as fund}
        <small><b>{fund.symbol}</b> {fund.name}</small>
      {/each}
    </div>
    <code>Each bar · symbol, time, observedAt, open, close</code>
    <p>Use unadjusted USD prices. Both clocks are increasing UTC milliseconds. Time starts a 15-minute bar from January 2026 onward. Record receipt at or after its close, no later than now. Moving “Known by” excludes bars received after that cutoff.</p>
    <input aria-label="Authorized local price files" type="file" accept=".json,application/json" multiple disabled={loading}
      onchange={e => { void inspect(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = ""; }}/>
    {#if loading}<small>Checking files…</small>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </details>
  <details class="foot">
    <summary>How timing and matching work</summary>
    <p>{#if comparison}Each event starts when its source observation arrives. Only activity already seen then can enter the comparison.{:else}The first eligible observation of each topic bin sets the event time. Tone filters require both measures to have arrived. Elevated means at least twice the baseline coverage share.{/if} Each move runs from the next bar’s open to the last close over the selected horizon. The bar containing receipt is excluded.</p>
    <p>Forward windows are assigned earliest first per instrument before grouping by coverage. Paired means use only those windows with a full, equal-length period ending before or at receipt, without reusing earlier windows. Comparisons against BTC and SPY require the same event and exact start and end times.</p>
    <p>Missing bars and partial intervals are excluded. US events and price windows must fall within scheduled 2026–2028 core hours. A 240-minute window cannot fit on both sides of an event in one US session. Prices are retrospective, may be revised, and exclude costs. Individual stocks represent companies, with no sector-wide inference. Small samples and shared shocks limit comparisons.</p>
  </details>
</section>

<style>
  section{--edge:1px solid var(--color-border-default);--ink:var(--color-text-secondary);--dim:var(--color-text-tertiary);--accent:var(--color-brand-primary);--soft:var(--color-brand-primary-soft);--aqua:var(--color-chart-secondary);container-type:inline-size;min-width:0;border:var(--edge);background:var(--color-surface-1);color:var(--color-text-primary);border-radius:9px;padding:clamp(12px,1.3vw,20px);font:13px/1.5 var(--font-sans)}
  header,.controls,.lineup,.ticker,.event,.empty,.notice,.missing{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
  header,.event,.notice{justify-content:space-between}
  h3,h4,p{margin:0}
  h3{font:600 18px/1.35 var(--font-sans);letter-spacing:-.025em}
  h4{font:600 14px/1.4 var(--font-sans)}
  p{color:var(--ink);margin:5px 0;font-size:12px}
  small,code,.line,.paired,.event{font:11px/1.45 var(--font-mono);color:var(--dim)}
  .kicker,.group{font-weight:500;text-transform:uppercase;letter-spacing:.08em;font-size:10px}
  .kicker{color:var(--aqua)}
  button,select,input::file-selector-button{cursor:pointer;background:var(--color-surface-1);color:inherit;border:var(--edge);border-radius:5px;padding:6px 10px;font:500 12px var(--font-sans)}
  button:disabled{opacity:.4;cursor:default}
  button:enabled:hover,select:hover,input::file-selector-button:hover{background:var(--soft);border-color:var(--accent)}
  .switch{display:flex;background:var(--color-surface-0);padding:2px;border-radius:6px;border:var(--edge)}
  .switch button{background:none;border:1px solid transparent;color:var(--ink);font:500 11px var(--font-mono);padding:5px 8px}
  button[aria-pressed="true"]{border-color:var(--accent);background:var(--soft);color:var(--accent)}
  .body{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:18px;margin:14px 0}
  .group{display:block;margin:10px 0 3px;color:var(--ink)}
  .line{display:grid;grid-template-columns:minmax(105px,1fr) 33px minmax(100px,1.4fr) 75px;gap:7px;align-items:center;text-align:right;width:100%;padding:6px 8px}
  .headings{border-bottom:var(--edge)}
  .line>:first-child{text-align:left}
  .instrument{border:1px solid transparent;color:var(--ink);background:transparent}
  .ticker{gap:6px;flex-wrap:nowrap;min-width:0}
  .ticker :global(svg){flex-shrink:0}
  .ticker b,.event b{font-weight:500;color:var(--color-text-primary)}
  .label{color:var(--dim);font:11px var(--font-sans);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sectors{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,216px),1fr));gap:4px 10px;margin:10px 0}
  .sectors b{display:inline-block;width:36px;color:var(--aqua)}
  .change,.paired{display:grid;align-items:center;grid-template-columns:1fr 63px;gap:5px}
  .paired{grid-template-columns:55px 1fr 65px;min-height:21px;color:var(--ink)}
  .paired b{text-align:right}
  .track{height:7px;position:relative;display:block;background:var(--color-surface-0);border-radius:2px}
  .track::after,.plot::after{content:"";position:absolute;pointer-events:none;background:var(--dim);opacity:.52}
  .track::after{width:1px;top:-2px;bottom:-2px;left:50%}
  i{display:block;position:absolute;border-radius:2px}
  .track i{height:100%}
  article,.empty,.notice{border:var(--edge);border-radius:7px;padding:14px;background:linear-gradient(120deg,color-mix(in srgb,var(--accent) 7%,transparent),transparent 78%),var(--color-surface-0)}
  article{align-self:start;min-width:0}
  .lineup small:last-child{margin-left:auto}
  .summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin-top:12px}
  strong{font:500 18px var(--font-mono);display:block}
  .timeline{border-top:var(--edge);padding-top:10px;margin-top:12px;gap:5px}
  .timeline small{margin-right:auto}
  .timeline button{font-size:15px;padding:3px 8px}
  .plot{display:flex;justify-content:center;gap:2px;position:relative;height:73px;margin:8px 0}
  .plot::after{height:1px;left:0;right:0;top:50%}
  .bar{flex:1 1 0;min-width:0;max-width:44px;position:relative;border:1px solid transparent;background:transparent;border-radius:3px;padding:0}
  .bar i{min-height:1px;width:68%;left:16%}
  .skips{display:block;margin-top:8px}
  .notice,.empty{margin:12px 0}
  .notice{color:var(--aqua);font-size:12px}
  .empty{padding:16px;gap:14px}
  .empty div{flex:1 1 240px}
  .empty svg{fill:none;stroke:var(--aqua);stroke-width:1.4;stroke-linecap:round}
  .empty p{margin:2px 0}
  .schedule{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,195px),1fr));gap:4px;margin-bottom:14px}
  .schedule div{display:grid;gap:3px;padding:7px 9px;border-top:2px solid var(--accent);background:var(--color-surface-0)}
  .schedule div:last-child{border-top-color:var(--aqua)}
  .schedule b{font:500 12px var(--font-mono)}
  a,summary{color:var(--accent);font:500 12px/1.5 var(--font-sans);cursor:pointer}
  .missing{gap:5px 18px;margin-bottom:10px}
  .missing b{color:var(--ink);font-weight:500}
  .foot{border-top:var(--edge);padding-top:8px;margin-top:8px}
  code{display:block;overflow-wrap:anywhere;margin-top:4px}
  input{max-width:100%;margin:6px 0;font-size:12px}
  [role="alert"]{color:var(--color-down)}
  @container(max-width:980px){.label{display:none}.line{grid-template-columns:67px 30px minmax(90px,1fr) 72px}}
  @container(max-width:760px){.body{grid-template-columns:minmax(0,1fr);gap:8px}.label{display:inline}.line{grid-template-columns:135px 35px minmax(80px,1fr) 72px}}
  @container(max-width:460px){.label{display:none}.line{grid-template-columns:61px 26px minmax(63px,1fr) 64px;gap:4px;padding:6px 3px}.ticker{gap:4px}.summary strong{font-size:15px}.controls{gap:6px}.switch button{padding:6px}.change{grid-template-columns:1fr 56px}article{padding:10px}}
  @container(max-width:300px){.line{grid-template-columns:57px 25px 1fr}.line>:last-child{display:none}.summary{grid-template-columns:1fr 1fr}}
</style>
