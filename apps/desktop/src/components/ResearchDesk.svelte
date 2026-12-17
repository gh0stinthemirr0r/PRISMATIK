<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    atCutoff, fields, filingFields, filingLink, maxFileBytes, parseResearch, utcCutoff,
    type Basis, type ResearchMode, type ResearchRow,
  } from "$lib/research";
  import {
    analyzeCorpus, appendCorpus, emptyCorpus, maxFiles,
    type Corpus, type Horizon,
  } from "$lib/researchCorpus";

  let { mode, symbol }: { mode: ResearchMode; symbol: string } = $props();
  const filings = $derived(mode === "filings");
  const title = $derived(filings ? "Filing revisions" : "Macro releases");
  let input: HTMLInputElement;
  let rows = $state.raw<ResearchRow[]>([]);
  let basis = $state<Basis>("observed");
  let cutoff = $state("");
  let search = $state("");
  let selected = $state("");
  let pageSize = $state(50);
  let error = $state("");
  let busy = $state(false);
  let generation = 0;
  let corpusView = $state(false);
  let corpus = $state.raw<Corpus | null>(null);
  let corpusCutoff = $state("");
  let query = $state("");
  let horizon = $state<Horizon>(30);
  let eventCount = $state(50);
  let conflictCount = $state(20);
  let message = $state("");
  const days = [30, 90, 360] as const;
  const instant = $derived(utcCutoff(corpusView ? corpusCutoff : cutoff));
  const report = $derived(corpusView && corpus ? analyzeCorpus(corpus, instant, horizon, query) : null);
  const peak = $derived(Math.max(1, ...(report?.bins.map(bin => bin.count) ?? [])));
  const steps = $derived([...new Set(corpusView ? corpus?.rows.map(record => record.observed) : rows.map(record =>
    basis === "observed" ? record.observed : record.published,
  ).filter((value): value is number => value !== null))].sort((a, b) => a - b));
  const previous = $derived(steps.findLast(time => time < instant));
  const next = $derived(steps.find(time => time > instant));
  const history = $derived(corpusView ? [] : atCutoff(rows, basis, instant));
  const matches = $derived(history.filter(({last}) =>
    [last.series, last.symbol, last.cik, last.unit, last.source, last.period]
      .join(" ").toLowerCase().includes(search.trim().toLowerCase())));
  const active = $derived(matches.find(item => item.last.group === selected) ?? matches[0]);
  const iso = (ms: number) => new Date(ms).toISOString();
  const stamp = (ms: number) => iso(ms).slice(0, 19).replace("T", " ");
  const elapsed = (ms: number | null) => ms === null ? "—" : ms < 60_000 ? "<1 min" :
    ms < 3_600_000 ? Math.floor(ms / 60_000) + " min" :
    ms < 86_400_000 ? Math.floor(ms / 3_600_000) + " h" : Math.floor(ms / 86_400_000) + " d";

  function switchView(next: boolean) {
    if (next === corpusView) return;
    corpusView = next;
    error = "";
  }

  function clear() {
    generation++;
    if (corpusView) {
      corpus = null;
      corpusCutoff = query = message = error = "";
      eventCount = 50;
      conflictCount = 20;
      horizon = 30;
      busy = false;
      return;
    }
    rows = [];
    search = selected = error = cutoff = "";
    basis = "observed";
    busy = false;
    pageSize = 50;
  }

  function jump(time: number | undefined) {
    if (time === undefined) return;
    if (corpusView) corpusCutoff = iso(time).slice(0, -1);
    else cutoff = iso(time).slice(0, -1);
  }

  function latest() {
    jump(steps.at(-1) ?? Math.max(...rows.map(item => item.published)));
  }

  async function openFile() {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || busy) return;
    if (corpusView) {
      const id = ++generation;
      const kind = mode;
      busy = true;
      message = error = "";
      try {
        if (files.length > maxFiles || files.some(file => file.size > maxFileBytes)) {
          throw new Error("Choose up to 16 JSON files of 2 MiB each.");
        }
        const buffers = await Promise.all(files.map(file => file.arrayBuffer()));
        if (generation !== id || kind !== mode) return;
        const update = await appendCorpus(corpus ?? emptyCorpus(kind), buffers);
        if (generation !== id || kind !== mode) return;
        const follow = !corpus || instant === corpus.rows.at(-1)?.observed;
        corpus = update.corpus;
        if (follow) jump(corpus.rows.at(-1)?.observed);
        message = (files.length - update.duplicates) + " added · " + update.duplicates + " duplicate files skipped";
      } catch (cause) {
        if (generation === id) error = "Batch unchanged. " + (cause instanceof Error ? cause.message : "Unable to read files.");
      } finally {
        if (generation === id) busy = false;
      }
      return;
    }
    const file = files[0];
    clear();
    const id = generation;
    const kind = mode;
    busy = true;
    try {
      if (file.size > maxFileBytes) throw new Error("Choose a JSON file up to 2 MiB.");
      const text = await file.text();
      if (generation !== id || kind !== mode) return;
      rows = parseResearch(text, kind);
      latest();
    } catch (cause) {
      if (generation === id) error = cause instanceof Error ? cause.message : "Unable to read the file.";
    } finally {
      if (generation === id) busy = false;
    }
  }
  onDestroy(() => { generation++; });
</script>

<svelte:head><title>{title} · PRISMATIK</title></svelte:head>

<div class="research">
  <header>
    <h1>{title}</h1>
    <div class="segment" role="group" aria-label="Local research view">
      <button aria-pressed={!corpusView} disabled={busy} onclick={() => switchView(false)}>Inspect file</button>
      <button aria-pressed={corpusView} disabled={busy} onclick={() => switchView(true)}>Observed corpus</button>
    </div>
    <div class="actions">
      <input hidden type="file" accept=".json,application/json" multiple={corpusView} bind:this={input} onchange={openFile} />
      {#if corpusView ? corpus : rows.length}<button onclick={clear}>{corpusView ? "Clear corpus" : "Clear file"}</button>{/if}
      <button class="primary" onclick={() => input.click()} disabled={busy}>
        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M2 15V6a1 1 0 011-1h5l2 2h7a1 1 0 011 1v7a1 1 0 01-1 1H3a1 1 0 01-1-1Z"/>
        </svg>
        {busy ? "Reading…" : corpusView ? "Add JSON files" : rows.length ? "Replace file" : "Open JSON"}
      </button>
    </div>
  </header>
  {#if error}<p role="alert">{error}</p>{/if}

  {#if corpusView ? !corpus : !rows.length}
    <section class="intro">
      <div class="art" aria-hidden="true">
        <svg width="78" height="78" viewBox="0 0 78 78">
          <path class="violet" d="M8 19h33l11 10v35H8zM41 19v11h11M15 54h23M15 46h15"/>
          <path class="paper" d="M25 9h32l12 12v36H25zM57 9v12h12"/>
          <path d="M34 30h21M34 38h13M34 46h27"/>
        </svg>
      </div>
      <div>
        <span class="caption violet">{filings ? "SEC EDGAR" : "FRED · ALFRED · ECB"}</span>
        <h2>{corpusView ? "Trace what arrived, and when" : filings ? "Trace a fact to its filing" : "Compare an economic release with its revisions"}</h2>
        <p>
          {#if corpusView}
            Add authorized {filings ? "filing" : "macro"} exports with observedAt on every row. Compare first sightings, revisions and quiet periods. Files stay in this view’s memory until you clear the corpus or leave.
          {:else}
            {filings ? "Compare issuer disclosures for the same period, concept and unit. Open the filing index for any version."
            : "Set a historical cutoff and inspect which values were available on that date."}
            Open an authorized, normalized export. The file stays in memory until you clear it or leave this view.
          {/if}
        </p>
      </div>
    </section>
  {:else if corpusView && corpus && report}
    <section class="controls">
      <label class="caption">As of · UTC
        <input type="datetime-local" step="0.001" bind:value={corpusCutoff} />
      </label>
      <div class="segment" role="group" aria-label="Step through observed times">
        <button aria-label="Previous observation" disabled={previous === undefined} onclick={() => jump(previous)}>←</button>
        <button aria-label="Next observation" disabled={next === undefined} onclick={() => jump(next)}>→</button>
      </div>
      <button onclick={latest}>Latest observed</button>
      <input type="search" aria-label="Filter corpus indicators and events" placeholder={filings ? "Issuer or concept" : "Series or source"} bind:value={query} />
      <div class="segment" role="group" aria-label="Indicator lookback">
        {#each days as period}
          <button aria-pressed={horizon === period} onclick={() => horizon = period}>{period}d</button>
        {/each}
      </div>
    </section>
    <p class="note" role="status">{message ? message + " · " : ""}In memory only. Imported timestamps are unverified.</p>
    {#if !Number.isFinite(instant)}
      <p class="note">Choose a valid UTC cutoff.</p>
    {:else}
      <section class="panel pulse" aria-label="Observed coverage">
        <div class="bar">
          <h2>Imported activity</h2>
          <span class="caption">{query.trim() ? "Filtered · " : ""}Trailing {horizon} days</span>
        </div>
        <div class="metrics">
          <div><span class="caption">Attention</span><b class="mark">{report.attention}</b><small>First sightings</small></div>
          <div><span class="caption">Revisions</span><b>{report.revisions}</b><small>Value changes</small></div>
          <div><span class="caption">Diffusion</span><b class="violet">{report.diffusion}</b><small>Distinct {filings ? "issuer CIKs" : "source labels"}</small></div>
          <div><span class="caption">Silence</span><b>{elapsed(report.silence)}</b><small>Since last first sighting</small></div>
        </div>
        <div class="histogram" role="group" aria-label="First sightings per interval. Choose a bar to set the cutoff.">
          {#each report.bins as bin}
            {@const hint = bin.count + " first sightings in " + horizon / 30 + "d ending " + stamp(bin.end) + " UTC"}
            <button aria-label={hint} title={hint} disabled={!bin.count} onclick={() => jump(bin.end)}>
              <span style:height={100 * bin.count / peak + "%"}></span>
            </button>
          {/each}
        </div>
        <div class="axis"><span>{stamp(instant - horizon * 86_400_000).slice(0,10)}</span>
          <span>{horizon / 30}d per bar</span><span>{stamp(instant).slice(0,10)}</span></div>
        <p>Counts describe imported versions only. A quiet interval may mean missing exports. Source breadth cannot establish public awareness or information transfer.</p>
      </section>
      <div class="split">
        <section class="panel">
          <div class="bar">
            <h2>First sightings</h2>
            <span class="caption">{report.events.length} through cutoff</span>
          </div>
          <div class="scroll">
            {#each report.events.slice(-eventCount).reverse() as event}
              {@const row = event.row}
              <details class="event">
                <summary>
                  <span><b>{row.symbol || row.source} · {row.series}</b><small>{stamp(row.observed)} UTC</small></span>
                  <span class:violet={event.kind === "Backfill"} class:mark={event.kind === "Revised"}>{event.kind}</span>
                  <span>{row.value ?? "Withdrawn"}<small>{row.unit}</small></span>
                </summary>
                <small>Observed · {iso(row.observed)}<br/>Published · {row.publishedAt}<br/>Period · {row.periodStart ? row.periodStart + " → " : ""}{row.period}</small>
                {#if event.before}<small>Previously known · {event.before.value ?? "Withdrawn"} · {event.before.publishedAt}</small>{/if}
                {#if row.cik}<small>CIK {row.cik} · {row.accession}</small>{/if}
                <small>Row {row.row} · SHA-256 {row.hash}</small>
              </details>
            {:else}
              <p class="empty">No matching first sightings through this cutoff.</p>
            {/each}
          </div>
          {#if report.events.length > eventCount}
            <button class="more" onclick={() => eventCount += 50}>Show earlier observations</button>
          {/if}
        </section>
        <section class="panel audit">
          <div class="bar"><h2>Cutoff audit</h2><span class="caption">All series</span></div>
          <div class="identity">
            <b>{report.visible} rows · {report.repeated} repeated</b>
            {#if report.first !== undefined && report.last !== undefined}
              <small>{stamp(report.first)} → {stamp(report.last)} UTC</small>
            {/if}
            <small class:danger={report.conflicts.length > 0}>{report.conflicts.length} conflicting groups excluded</small>
          </div>
          <div class="scroll">
            {#each report.conflicts.slice(0, conflictCount) as conflict}
              <details class="issue">
                <summary>{conflict.first.symbol || conflict.first.source} · {conflict.first.series} · {conflict.first.period}</summary>
                <small class="danger">{conflict.reason} · {conflict.first.unit}</small>
                {#each [conflict.first, conflict.other] as row}
                  <small><b>{row.symbol || row.source} · {row.value ?? "Withdrawn"}</b><br/>{row.accession} {row.publishedAt}<br/>Observed · {iso(row.observed)}<br/>Row {row.row} · SHA-256 {row.hash}</small>
                {/each}
              </details>
            {/each}
            {#if report.conflicts.length > conflictCount}
              <button class="more" onclick={() => conflictCount += 20}>Show more conflicts</button>
            {/if}
          </div>
          <p>Each release counts once at its earliest observation. Simultaneous observations sort by publication time. An older release arriving late is a backfill. Conflicts exclude the affected series, unit and period for that source or issuer. The audit shows the first conflicting pair.</p>
        </section>
      </div>
    {/if}
    <details class="format">
      <summary>Imported files <span class="caption">{corpus.files.length} of 16 · {corpus.rows.length} rows · All dates</span></summary>
      <p>SHA-256 identifies the exact local bytes. It cannot verify their source. Adding files leaves prior imports intact.</p>
      {#each corpus.files as file, i}
        <small>File {i + 1} · {file.count} rows · <span class="mark">{file.hash}</span></small>
      {/each}
    </details>
  {:else}
    <section class="controls">
      <div class="segment" role="group" aria-label="History basis">
        <button aria-pressed={basis === "observed"} onclick={() => basis = "observed"}>Observed</button>
        <button aria-pressed={basis === "reconstructed"} onclick={() => basis = "reconstructed"}>Reconstructed</button>
      </div>
      <label class="caption">As of · UTC
        <input type="datetime-local" step="0.001" bind:value={cutoff} />
      </label>
      <div class="segment" role="group" aria-label="Step through releases">
        <button aria-label="Previous cutoff" title="Previous cutoff" disabled={previous === undefined} onclick={() => jump(previous)}>←</button>
        <button aria-label="Next cutoff" title="Next cutoff" disabled={next === undefined} onclick={() => jump(next)}>→</button>
      </div>
      <button onclick={latest}>Latest in file</button>
      <input type="search" aria-label="Search visible records" placeholder={filings ? "Ticker, CIK or fact" : "Series, unit or source"} bind:value={search} />
      {#if filings && symbol}
        <button aria-pressed={search === symbol} onclick={() => search = search === symbol ? "" : symbol}>{symbol}</button>
      {/if}
    </section>
    <p class="note" class:violet={basis === "reconstructed"} role="status">
      {#if !Number.isFinite(instant)}
        Choose a valid UTC cutoff.
      {:else if basis === "observed"}
        Only records with an observation time at or before the cutoff appear. Times come from your file and are unverified.
      {:else}
        Reconstructed from publication dates. This cannot establish when anyone actually retrieved the data.
      {/if}
    </p>
    {#if active}
      <div class="split">
        <section class="panel">
          <div class="bar"><h2>{filings ? "Reported facts" : "Release history"}</h2><span class="caption">{matches.length} visible</span></div>
          <div class="scroll">
            <div class="row caption"><span>{filings ? "Issuer · Concept" : "Source · Series"}</span><span>First in view</span><span>As of cutoff</span><span>Change</span></div>
            {#each matches.slice(0, pageSize) as item (item.last.group)}
              {@const record = item.last}
              <button class="row" aria-pressed={record.group === active.last.group} onclick={() => selected = record.group}>
                <span><b>{record.symbol || record.source} · {record.series}</b><small>{record.period} · {record.unit}</small></span>
                <span>{item.first.value ?? "Withdrawn"}</span>
                <span>{record.value ?? "Withdrawn"}</span>
                <span class:mark={item.delta?.startsWith("+")} class:violet={item.delta?.startsWith("-")}>
                  {item.versions.length > 1 ? item.delta ?? "—" : "—"}
                </span>
              </button>
            {/each}
          </div>
          {#if matches.length > pageSize}
            <button class="more" onclick={() => pageSize += 50}>Show more records</button>
          {/if}
        </section>
        <section class="panel detail">
          <div class="bar"><h2>Source records</h2><span class="caption violet">{active.last.source}</span></div>
          <div class="identity">
            <b>{active.last.series} · {active.last.unit}</b>
            <small>{active.last.periodStart ? active.last.periodStart + " → " : "Period · "}{active.last.period}</small>
            {#if filings}<small>CIK {active.last.cik}</small>{/if}
          </div>
          <ol>
            {#each active.versions as record (record.row)}
              <li>
                <div><b>{record.value ?? "Withdrawn"}</b><span class="caption">Row {record.row}</span></div>
                <small>Published · {record.publishedAt}</small>
                {#if basis === "observed" && record.observed !== null}
                  <small>Observed · {new Date(record.observed).toISOString()}</small>
                {/if}
                {#if filings}
                  <a href={filingLink(record.cik, record.accession)} target="_blank" rel="noopener noreferrer" data-sveltekit-reload>
                    {record.symbol} · {record.accession} ↗
                  </a>
                {/if}
              </li>
            {/each}
          </ol>
        </section>
      </div>
    {:else}
      <section class="panel empty">
        <h2>No matching records</h2>
        <p>{search ? "Clear the search or change the cutoff." : basis === "observed" ?
          "Try a later cutoff. For a file without retrieval times, switch to Reconstructed." :
          "Choose a cutoff on or after the first publication."}</p>
      </section>
    {/if}
  {/if}
  <details class="format" open={corpusView ? !corpus : !rows.length}>
    <summary>File format <span class="caption">JSON · 2 MiB · 5,000 rows max</span></summary>
    <p>Use an array of objects, one per version. Normalize your export first. These are the accepted field names.</p>
    {#if corpusView}
      <p>Each imported file needs observation times. A session accepts up to 16 files and 20,000 rows total. If any file fails validation, the whole batch stays out. Use Inspect file to explore publication dates separately.</p>
    {/if}
    <code>{[...fields, ...(filings ? filingFields : []), "observedAt"].join("  ·  ")}</code>
    <dl>
      <dt>source / series</dt>
      <dd>{filings ? "SEC and the taxonomy-qualified concept. Use one issuer-wide fact per reporting context." :
        "FRED, ALFRED or ECB and the provider's series identifier. Keep the same source for every revision."}</dd>
      <dt>period / unit</dt>
      <dd>Reporting date as YYYY-MM-DD and the original unit of measure.</dd>
      <dt>value</dt><dd>Quoted decimal string without grouping separators.{filings ? "" : " Use null for a withdrawn ECB value."}</dd>
      <dt>publishedAt</dt><dd>UTC publication time ending in Z, or YYYY-MM-DD. Date-only releases enter reconstructed history at the end of that UTC day.</dd>
      <dt>observedAt</dt><dd>Actual retrieval time in YYYY-MM-DDTHH:mm:ssZ, with optional milliseconds. {corpusView ? "Required for every row." : "Omit if unknown."}</dd>
      {#if filings}
        <dt>symbol / cik</dt><dd>Uppercase ticker and issuer CIK as a string of up to ten digits.</dd>
        <dt>accession</dt><dd>SEC accession number in 10-2-6 digit groups separated by dashes. Only SEC archive links are generated.</dd>
        <dt>periodStart</dt><dd>YYYY-MM-DD for a duration fact, or null for an instant fact.</dd>
      {/if}
    </dl>
  </details>
</div>

<style>
  .research {
    --edge: 1px solid var(--color-border-default);
    padding: clamp(14px, 1.75vw, 32px);
    max-width: 1900px;
    margin: auto;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  header, .controls, .actions, .bar, li div, .segment, label, button {
    display: flex; align-items: center; gap: 10px;
  }
  header, .controls, label { flex-wrap: wrap; }
  header { margin-bottom: 18px; gap: 16px; }
  .actions { margin-left: auto; }
  h1, h2, p, ol, dl, dd { margin: 0; }
  h1 { font-size: clamp(23px, 2vw, 32px); font-weight: 600; letter-spacing: -.045em; }
  h2 { font-size: 16px; font-weight: 600; letter-spacing: -.02em; }
  .caption, dt { font: 11px var(--font-mono); letter-spacing: .07em; text-transform: uppercase; color: var(--color-text-tertiary); }
  p, dd, small { color: var(--color-text-secondary); line-height: 1.6; }
  p[role=alert] { padding: 12px 0; color: var(--color-danger); }
  button, .controls input {
    cursor: pointer; font-size: 13px; font-weight: 500; border: var(--edge); min-height: 36px;
    padding: 7px 12px; background: var(--color-surface-1); border-radius: 6px; color: inherit;
  }
  .controls input { cursor: text; max-width: 100%; font: 12px var(--font-mono); color: var(--color-text-primary); }
  button:hover { background: var(--color-surface-2); }
  button:disabled { opacity: .48; cursor: default; }
  button.primary { color: var(--color-surface-solid); background: var(--color-brand-primary); border-color: transparent; font-weight: 600; }
  button.primary:hover { filter: brightness(1.08); }
  svg { stroke: currentColor; fill: none; stroke-linecap: round; stroke-linejoin: round; stroke-width: 1.6; }
  .intro, .panel, .format { border: var(--edge); background: var(--color-surface-1); border-radius: 6px; min-width: 0; }
  .intro { display: flex; align-items: center; padding: clamp(22px, 4vw, 58px); gap: clamp(20px, 3vw, 48px); }
  .intro h2 { font-size: clamp(20px, 2vw, 30px); margin: 8px 0; letter-spacing: -.035em; }
  .intro p { max-width: 68ch; }
  .art { color: var(--color-brand-primary); }
  .art .paper { fill: var(--color-surface-1); }
  .controls { gap: 14px; }
  .segment { gap: 0; border: var(--edge); border-radius: 6px; }
  .segment button { border: none; }
  button[aria-pressed=true] { background: var(--color-brand-primary-soft); color: var(--color-brand-primary); }
  .note { font-size: 13px; margin: 12px 0 16px; }
  .split { display: grid; grid-template-columns: minmax(0, 1fr) clamp(305px, 29vw, 430px); gap: 12px; align-items: start; }
  .bar, li div { justify-content: space-between; }
  .bar { border-bottom: var(--edge); padding: 14px 16px; }
  .pulse { margin-bottom: 12px; }
  .metrics { display:grid; grid-template-columns: repeat(4,minmax(0,1fr)); }
  .metrics > div { padding: 15px 18px 6px; }
  .metrics b { display:block; font:500 clamp(20px,2vw,28px) var(--font-mono); margin-top:6px; }
  .metrics small { margin:2px 0; }
  .histogram {
    height: 72px; display: grid; grid-template-columns: repeat(30,minmax(0,1fr)); gap:3px;
    margin: 10px 16px 0; border-bottom: var(--edge);
    background: linear-gradient(transparent 49%, var(--color-border-default) 50%, transparent 51%);
  }
  .histogram button {
    border: none; background:transparent; align-items:flex-end; border-radius:2px; padding:0; min-width:0;
  }
  .histogram span {
    width:100%; min-height:2px; border-radius:3px 3px 0 0;
    background:linear-gradient(var(--color-brand-primary),var(--color-brand-primary-soft));
  }
  .histogram button:disabled span { background: var(--color-text-tertiary); }
  .histogram button:enabled:hover span { background: var(--color-chart-secondary); }
  .axis { display:flex; flex-wrap:wrap; justify-content:space-between; margin:8px 16px; font:11px var(--font-mono); color:var(--color-text-tertiary); }
  .pulse p, .audit p { font-size:12px; padding: 5px 16px 14px; }
  .event, .issue { padding:12px 16px; border-bottom:var(--edge); font:12px var(--font-mono); }
  .event summary { display:grid; grid-template-columns:minmax(0,1fr) minmax(85px,.42fr) minmax(86px,.5fr); gap:10px; align-items:center; }
  .event summary::after { content:"+"; color:var(--color-text-tertiary); position:absolute; right:15px; }
  .event[open] summary::after { content:"−"; }
  .event summary { position:relative; padding-right:29px; }
  .event summary span:last-child { text-align:right; }
  .event[open], .issue[open] { background:var(--color-surface-2); }
  .event[open] > small, .issue small { margin-top:11px; }
  .danger { color:var(--color-danger); }
  .scroll, ol { overflow: auto; max-height: 54vh; }
  .row {
    display: grid; grid-template-columns: 1.6fr repeat(3, 1fr); gap: 12px; padding: 12px 16px;
    width: 100%; text-align: right; min-width: 560px;
  }
  .row span:first-child { text-align: left; }
  button.row { font: 12px var(--font-mono); border: none; border-top: var(--edge); border-radius: 0; }
  button.row[aria-pressed=true] { box-shadow: inset 3px 0 var(--color-brand-primary); }
  button.row:focus-visible { outline-offset: -3px; }
  b { font-weight: 600; }
  small, li a { display: block; margin-top: 5px; font: 11.5px/1.5 var(--font-mono); }
  .more { margin: 12px; }
  .identity, .empty { padding: 16px; }
  .empty p { margin-top: 8px; }
  ol { list-style: none; padding: 0; }
  li { position: relative; border-top: var(--edge); padding: 14px 14px 14px 32px; }
  li::before { content: ""; position: absolute; left: 14px; top: 20px; width: 7px; height: 7px; background: var(--color-chart-secondary); border-radius: 50%; }
  li:last-child::before { background: var(--color-brand-primary); }
  li b { font: 500 15px var(--font-mono); }
  .violet { color: var(--color-chart-secondary); }
  .mark, a, code { color: var(--color-brand-primary); }
  .format { margin-top: 14px; padding: 16px; }
  summary { cursor: pointer; font-weight: 500; }
  summary span { margin-left: 10px; }
  .format p { margin: 14px 0 10px; font-size: 13px; }
  code { display: block; white-space: pre-wrap; font: 12px/1.8 var(--font-mono); }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 10px 18px; margin-top: 16px; align-items: baseline; }
  dt { text-transform: none; }
  dd { font-size: 13px; }
  @media (max-width: 995px) { .split { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 620px) {
    .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); }
    .histogram { gap:2px; }
    .event summary { grid-template-columns: minmax(0,1fr) minmax(96px,.7fr); gap:4px; }
    .event summary span:first-child { grid-column:span 2; }
    .bar { flex-wrap:wrap; }
    .segment button { padding-inline:9px; }
    .intro { align-items: flex-start; flex-direction: column; }
    .actions { margin-left: 0; width: 100%; }
    dl { grid-template-columns: 1fr; gap: 5px; }
    dt { margin-top: 6px; }
    summary span { display: block; margin: 8px 0 0; }
  }
</style>
