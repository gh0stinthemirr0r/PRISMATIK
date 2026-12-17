<script lang="ts">
  import { sources, type Snapshot } from "$lib/markets";
  import { compareStrategies, type StrategyResult } from "$lib/strategy";

  type Rule = StrategyResult["id"];
  let { data, onAssistant, cost = $bindable(5), selected = $bindable<Rule>("trend") }: {
    data: Snapshot; onAssistant:()=>void; cost?: number; selected?: Rule;
  } = $props();
  const colors: Record<Rule, string> = {
    hold: "var(--color-text-secondary)",
    trend: "var(--color-chart-secondary)",
    breakout: "var(--color-brand-primary)",
    reversion: "var(--color-warning)",
  };
  let drawdown = $state(false);
  let cursor = $state<number | null>(null);
  let width = $state(680);
  let height = $state(240);
  const market = $derived(data.provider === sources.stocks ? "stocks" : "crypto");
  const report = $derived(compareStrategies(data.bars, data.interval, cost, market));
  const focus = $derived(report.rows.find(row => row.id === selected));
  const baseline = $derived(report.rows.find(row => row.id === "hold"));
  const scenarios = $derived([0, 5, 25, 50].map(bps => ({
    bps, rows: compareStrategies(data.bars, data.interval, bps, market).rows,
  })));
  const bars = $derived(data.bars.slice(report.trainBars, report.trainBars + report.testBars));
  const n = $derived(report.testBars);
  const index = $derived(cursor === null ? n : Math.min(cursor, n));
  const stamp = (time: number) => new Date(time * 1000).toISOString().slice(5, 16).replace("T", " ");
  const label = $derived(index > 0 && bars[index - 1]
    ? "Bar " + index + " · " + stamp(bars[index - 1].time) + " UTC"
    : "Before first test bar");
  const signed = (v: number) => (v > 0 ? "+" : "") + v.toFixed(2) + "%";

  function underwater(series: number[]) {
    let peak = 0;
    return series.map(value => {
      peak = Math.max(peak, value);
      return 100 * (value - peak) / (100 + peak);
    });
  }

  const traces = $derived(report.rows.map(row => ({
    id: row.id, name: row.name, values: drawdown ? underwater(row.series) : row.series,
  })));
  const extent = $derived.by(() => {
    const points = traces.flatMap(trace => trace.values);
    const low = Math.min(0, ...points);
    const high = Math.max(0, ...points);
    const raw = Math.max(.001, (high - low) / 4);
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = ([1, 2, 2.5, 5, 10].find(v => v * power >= raw) ?? 10) * power;
    const first = low === high ? -2 : Math.floor(low / step);
    const last = low === high ? 2 : Math.ceil(high / step);
    const ticks = Array.from({length: last - first + 1}, (_, i) => (i + first) * step);
    return { ticks, low: first * step, high: last * step };
  });
  const left = 6;
  const right = $derived(Math.max(10, width - 68));
  const bottom = $derived(height - 23);
  const x = (i: number) => left + (right - left) * i / Math.max(1, n);
  const y = (v: number) => 10 + (extent.high - v) * (bottom - 10) / (extent.high - extent.low);
  const count = $derived(Math.min(6, Math.max(1, Math.floor((right - left) / 85))));
  const ticks = $derived(Array.from({length: count + 1}, (_, i) => Math.round(i * n / count)));
  const paths = $derived(traces.map(trace => ({
    ...trace,
    d: trace.values.map((v, i) => (i ? "L" : "M") + x(i).toFixed(2) + " " + y(v).toFixed(2)).join(" "),
  })).sort((a, b) => Number(a.id === selected) - Number(b.id === selected)));

  function inspect(event: PointerEvent) {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    cursor = Math.max(0, Math.min(n, Math.round((event.clientX - rect.left - left) * n / (right - left))));
  }
  function keys(event: KeyboardEvent) {
    switch (event.key) {
      case "ArrowLeft": case "ArrowDown": cursor = Math.max(0, index - 1); break;
      case "ArrowRight": case "ArrowUp": cursor = Math.min(n, index + 1); break;
      case "Home": cursor = 0; break;
      case "End": case "Escape": cursor = null; break;
      default: return;
    }
    event.preventDefault();
  }
</script>

<section class="lab" aria-label="Historical strategy comparison">
  <header>
    <h2>Strategy comparison</h2>
    {#if report.status === "ready"}
      <small>{stamp(report.start)} → {stamp(report.end)} UTC</small>
    {/if}
    <span class="tag">Historical simulation</span>
  <button class="launch" onclick={onAssistant} aria-haspopup="dialog" aria-label="Ask ChatGPT about this rule">
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
      <path d="m8 3 1.7 5.3L15 10l-5.3 1.7L8 17l-1.7-5.3L1 10l5.3-1.7Z M16 1v6m-3-3h6"/>
    </svg>
    Ask ChatGPT
  </button>
  </header>
  {#if report.status !== "ready" || !focus || !baseline}
    <div class="empty" role="status">
      <h3>{report.status === "invalid" ? "Check market data" : "More history needed"}</h3>
      <p>{report.reason}</p>
      <p>Try another interval or instrument. The newest bar is always excluded.</p>
    </div>
  {:else}
    <div class="split">
      <div class="visual">
        <div class="toolbar">
          <div class="switch" role="group" aria-label="Chart metric">
            <button aria-pressed={!drawdown} onclick={() => drawdown = false}>Net return</button>
            <button aria-pressed={drawdown} onclick={() => drawdown = true}>Drawdown</button>
          </div>
          <small>{label}</small>
        </div>
        <div class="legend" role="group" aria-label="Inspect a rule">
          {#each traces as trace}
            <button style:--ink={colors[trace.id]} aria-pressed={selected === trace.id}
              onclick={() => selected = trace.id}>
              <span><i class:dashed={trace.id === "hold"}></i>{trace.name}</span>
              <b>{signed(trace.values[index])}</b>
            </button>
          {/each}
        </div>
        <div class="chart" bind:clientWidth={width} bind:clientHeight={height}
          role="slider" tabindex="0" aria-label="Inspect simulated results by test bar"
          aria-valuemin="0" aria-valuemax={n} aria-valuenow={index}
          aria-valuetext={label + ", " + traces.map(trace => trace.name + " " + signed(trace.values[index])).join(", ")}
          onpointermove={inspect} onpointerdown={inspect} onpointerleave={() => cursor = null}
          onkeydown={keys} onblur={() => cursor = null}>
          <svg width="100%" height="100%" aria-hidden="true">
            <defs>
              <linearGradient id="strategy-area" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stop-color={colors[selected]} stop-opacity={drawdown ? .02 : .16}/>
                <stop offset="100%" stop-color={colors[selected]} stop-opacity={drawdown ? .16 : .01}/>
              </linearGradient>
            </defs>
            {#each extent.ticks as v}
              <line x1={left} x2={right} y1={y(v)} y2={y(v)} class:zero={v === 0}/>
              <text x={width - 1} y={y(v) + 4} text-anchor="end">{Number(v.toFixed(4))}%</text>
            {/each}
            {#each ticks as t}
              <line x1={x(t)} x2={x(t)} y1={10} y2={bottom}/>
              <text x={x(t)} y={height - 3} text-anchor={t === 0 ? "start" : "middle"}>{t === 0 ? "Start" : "Bar " + t}</text>
            {/each}
            {#each report.gapIndices as i}
              <line class="gap" x1={x(i)} x2={x(i)} y1={10} y2={bottom}/>
            {/each}
            {#each paths as trace}
              {@const active = selected === trace.id}
              {#if active}
                <path d={trace.d + " L" + right + " " + y(0) + " L" + left + " " + y(0) + " Z"} fill="url(#strategy-area)"/>
              {/if}
              <path d={trace.d} stroke={colors[trace.id]} fill="none" stroke-width={active ? 2.4 : 1.5}
                stroke-opacity={active ? 1 : .77} stroke-dasharray={trace.id === "hold" ? "5 4" : undefined}/>
            {/each}
            <line class="cursor" x1={x(index)} x2={x(index)} y1={8} y2={bottom}/>
            {#each paths as trace}
              <circle cx={x(index)} cy={y(trace.values[index])} r={trace.id === selected ? 4.5 : 3.5}
                fill={colors[trace.id]} stroke="var(--color-surface-1)" stroke-width="1.5"/>
            {/each}
          </svg>
        </div>
        <div class="window">
          <span>{report.trainBars} warm-up · {report.eligibleBars} of {n} test bars eligible</span>
          <span class:warning={report.gaps > 0}>{report.gaps} gap reset{report.gaps === 1 ? "" : "s"}</span>
        </div>
      </div>
      <aside>
        <h3 style:--ink={colors[selected]}><i class:dashed={selected === "hold"}></i>{focus.name}</h3>
        <p>{focus.rule}</p>
        <div class="control">
          <label for="strategy-cost">Cost per side <b>{cost} bp</b></label>
          <input id="strategy-cost" type="range" min="0" max="100" step="1" bind:value={cost}
            aria-valuetext={cost + " basis points per side"} />
          <small>Assumed cost on each entry and exit</small>
        </div>
        <div class="sensitivity">
          <span class="caption">Cost sensitivity</span><span class="caption">Net return</span>
          {#each scenarios as scenario}
            {@const result = scenario.rows.find(row => row.id === selected)}
            <button aria-pressed={cost === scenario.bps} onclick={() => cost = scenario.bps}>
              <span>{scenario.bps} bp</span>
              <span class="dots"></span>
              <b>{result ? signed(result.net) : "—"}</b>
            </button>
          {/each}
        </div>
        {#if focus.trades === 0}
          <p class="warning">No trades for this rule in the eligible window.</p>
        {/if}
      </aside>
    </div>
    <div class="table">
      <table aria-label="Full test window results">
        <thead>
          <tr><th scope="col">Full test window</th><th scope="col">Gross</th><th scope="col">Net</th>
            <th scope="col">vs hold</th><th scope="col">Max drawdown</th><th scope="col">Exposure</th><th scope="col">Trades</th></tr>
        </thead>
        <tbody>
          {#each report.rows as row}
            <tr class:active={selected === row.id} style:--ink={colors[row.id]}>
              <th scope="row">
                <button aria-pressed={selected === row.id} onclick={() => selected = row.id}>
                  <i class:dashed={row.id === "hold"}></i>{row.name}
                </button>
              </th>
              <td>{signed(row.gross)}</td>
              <td class:gain={row.net > 0} class:loss={row.net < 0}><b>{signed(row.net)}</b></td>
              <td>{row.id === "hold" ? "—" : (row.net > baseline.net ? "+" : "") + (row.net - baseline.net).toFixed(2) + " pp"}</td>
              <td>{row.drawdown.toFixed(2)}%</td>
              <td>{row.exposure.toFixed(1)}%</td>
              <td>{row.trades}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <footer>
      <p>Short historical sample for education only. Results change as the window rolls. No forecast or order placement.</p>
      <details>
        <summary>How this test works</summary>
        <p>The first half warms up fixed rules. Each rule can hold the asset or stay in cash. A signal at a bar close takes effect at the next open. Bar labels use opening times in UTC. The newest bar is excluded.</p>
        {#if market === "stocks"}
          <p>US stocks use the 2026–28 NYSE regular calendar in New York time. The test keeps extended-hours bars and carries positions across scheduled closures. It cannot verify extended-hours coverage or unexpected halts. Missing intraday bars and skipped sessions reset the test.</p>
        {/if}
        <p>Every rule, including buy and hold, requires 21 uninterrupted prior bars. At an unexplained gap the simulation resets at the last close and skips the missing return. That price may have been unavailable. The test closes remaining positions at the end. Trades count round trips. Exposure measures time invested as a share of all test bars.</p>
        <p>One basis point is 0.01%. Net returns include the selected cost per side. The hold comparison uses percentage points. Drawdown tracks the decline from the previous net peak. Actual fills, liquidity and taxes can differ from this simulation.</p>
      </details>
    </footer>
  {/if}
</section>

<style>
  .lab {
    --edge: 1px solid var(--color-border-default);
    --muted: var(--color-text-tertiary);
    --pad: clamp(13px, 1.4vw, 24px);
    container-type: inline-size;
    min-width: 0;
    font-size: 13px;
    color: var(--color-text-primary);
    background: var(--color-surface-1);
    font-variant-numeric: tabular-nums;
  }
  header, .toolbar, .window, .switch, .legend span, h3, label, th button, .sensitivity button {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  header { flex-wrap: wrap; gap: 8px 18px; padding: 13px var(--pad); border-bottom: var(--edge); }
  h2, h3, p { margin: 0; }
  h2 { font-size: 17px; font-weight: 600; letter-spacing: -.03em; }
  h3 { font-size: 15px; font-weight: 600; }
  small, .window, .caption, .tag { font: 500 11px/1.45 var(--font-mono); color: var(--muted); }
  .tag, .caption, thead th { text-transform: uppercase; letter-spacing: .055em; font-size: 10px; }
  .launch { display:flex;gap:7px;align-items:center;justify-content:center;background:var(--color-brand-primary-soft);color:var(--color-brand-primary);font-size:12px;padding:7px 10px;border:1px solid color-mix(in srgb,var(--color-brand-primary) 24%,transparent); }
  .tag { margin-left: auto; color: var(--color-chart-secondary); }
  p { line-height: 1.5; color: var(--color-text-secondary); }
  .empty { display: grid; align-content: center; gap: 8px; padding: 36px var(--pad); min-height: 250px; }
  button {
    color: var(--color-text-secondary);
    font: 500 12px var(--font-sans);
    border: 0;
    padding: 0;
    border-radius: 5px;
    background: transparent;
    cursor: pointer;
  }
  button:hover { color: var(--color-text-primary); background: var(--color-surface-2); }
  b { color: inherit; font: 600 12px var(--font-mono); }
  .split { display: grid; grid-template-columns: minmax(0, 1fr) clamp(254px, 24%, 350px); }
  .visual { padding: 12px var(--pad); min-width: 0; display: flex; flex-direction: column; gap: 12px; }
  .toolbar, .window { flex-wrap: wrap; justify-content: space-between; }
  .switch { background: var(--color-surface-solid); border-radius: 6px; border: var(--edge); padding: 2px; gap: 2px; }
  .switch button { padding: 5px 12px; }
  .switch button[aria-pressed=true], .sensitivity button[aria-pressed=true] {
    background: var(--color-brand-primary-soft);
    color: var(--color-brand-primary);
  }
  .legend { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
  .legend button {
    display: grid;
    gap: 2px;
    justify-items: start;
    padding: 7px 10px;
    text-align: left;
    border: 1px solid transparent;
  }
  .legend button[aria-pressed=true] {
    background: color-mix(in srgb, var(--ink) 7%, transparent);
    border-color: color-mix(in srgb, var(--ink) 28%, transparent);
    color: var(--color-text-primary);
  }
  .legend b { font-size: 16px; letter-spacing: -.025em; color: var(--ink); }
  i { width: 14px; flex-shrink: 0; border-top: 2px solid var(--ink); }
  i.dashed { border-top-style: dashed; }
  .chart { position: relative; height: clamp(190px, 26vh, 395px); flex-grow: 1; touch-action: pan-y; cursor: crosshair; }
  .chart svg { position: absolute; inset: 0; overflow: visible; }
  line { stroke: var(--color-border-default); stroke-width: 1; }
  .zero { stroke: var(--color-border-strong); stroke-width: 1.25; }
  .gap { stroke: var(--color-warning); stroke-opacity: .6; stroke-dasharray: 3 5; }
  .cursor { stroke: var(--color-text-secondary); stroke-dasharray: 2 3; stroke-opacity: .65; }
  text { font: 400 10px var(--font-mono); fill: var(--muted); user-select: none; }
  path { stroke-linecap: round; stroke-linejoin: round; }
  aside {
    border-left: var(--edge);
    background: color-mix(in srgb, var(--color-surface-solid) 42%, transparent);
    padding: var(--pad);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  aside > p { min-height: 3em; font-size: 12px; }
  .control { display: grid; gap: 4px; padding: 14px 0; border-block: var(--edge); }
  label { justify-content: space-between; font-weight: 500; }
  label b { color: var(--color-brand-primary); }
  .control input { width: 100%; height: 22px; margin: 0; accent-color: var(--color-brand-primary); cursor: pointer; }
  .control small { font: 400 12px var(--font-sans); }
  .sensitivity { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 2px; }
  .caption { margin-bottom: 5px; }
  .sensitivity button { grid-column: span 2; padding: 6px 9px; font: 500 12px var(--font-mono); }
  .dots { flex: 1; border-bottom: 1px dotted var(--color-border-strong); }
  .table { overflow-x: auto; border-top: var(--edge); }
  table { width: 100%; min-width: 660px; border-spacing: 0; font: 400 12px var(--font-mono); }
  th, td { text-align: right; padding: 8px var(--pad); white-space: nowrap; border-bottom: var(--edge); }
  th:first-child { text-align: left; }
  thead th { font-weight: 500; color: var(--muted); background: var(--color-surface-solid); }
  tbody th { padding-block: 0; }
  th button { min-height: 35px; }
  tbody tr.active { background: color-mix(in srgb, var(--ink) 6%, transparent); }
  .active th { box-shadow: inset 2px 0 var(--ink); }
  th button[aria-pressed=true] { color: var(--color-text-primary); }
  .gain { color: var(--color-up); }
  .loss { color: var(--color-down); }
  .warning { color: var(--color-warning); }
  footer { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; padding: 12px var(--pad); }
  footer p { font-size: 12px; color: var(--muted); }
  details[open] { width: 100%; }
  summary { color: var(--color-brand-primary); font-weight: 500; cursor: pointer; }
  details p { max-width: 95ch; color: var(--color-text-secondary); margin-top: 8px; }
  @container (max-width: 900px) {
    .split { grid-template-columns: minmax(0, 1fr); }
    aside { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; border-left: 0; border-top: var(--edge); }
    aside h3, aside > p, .control { grid-column: 1; }
    .control { padding: 8px 0 0; border-bottom: none; }
    .sensitivity { grid-column: 2; grid-row: 1 / span 3; }
    aside > p { min-height: auto; }
    th, td { padding-inline: 11px; }
  }
  @container (max-width: 590px) {
    .tag { display: none; }
    .legend { grid-template-columns: 1fr 1fr; gap: 4px; }
    .legend button { padding: 5px; }
    .legend b { font-size: 14px; }
    .toolbar small { width: 100%; }
    aside { display: flex; gap: 10px; }
    .control { padding-block: 9px; border-bottom: var(--edge); }
    th:first-child { position: sticky; left: 0; background-color: var(--color-surface-1); }
  }
</style>
