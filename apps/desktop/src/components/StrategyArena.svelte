<script lang="ts">
  import { untrack } from "svelte";
  import { instruments, stamp, usd, type Snapshot } from "$lib/markets";
  import { paperNames, type PaperAccount } from "$lib/paper";
  import {
    advanceArena, allocation, closedMetrics, compareOperator, createArena, frameLimit, members, phases, replayArena, strategies, type Arena,
  } from "$lib/strategyArena";
  import AssetMark from "./AssetMark.svelte";
  import NewsStudy from "./NewsStudy.svelte";

  let { snapshots, interval, now, collecting, paper = null }: {
    snapshots: Snapshot[]; interval: number; now: number; collecting: boolean; paper?: PaperAccount | null;
  } = $props();

  const uid = $props.id();
  let session = $state.raw<Arena>(createArena(untrack(() => interval)));
  let replay = $state.raw<Arena | null>(null);
  let replayError = $state("");
  let sample = $state("");
  let history = $state(false);
  let selected = $state(1);
  let scope = $state("all");
  let cost = $state(10);
  let confirmReset = $state(false);
  let underwater = $state(false);
  let cursor = $state<number | null>(null);
  let width = $state(550);
  let height = $state(185);

  $effect(() => {
    const next = interval;
    const feeds = snapshots;
    const time = now;
    const enabled = collecting;
    untrack(() => {
      if (session.interval !== next) {
        session = createArena(next, session.costBps);
        replay = null;
        replayError = "";
        confirmReset = false;
        cost = session.costBps;
        cursor = null;
      }
      session = advanceArena(session, feeds, time, enabled);
    });
  });

  function reset() {
    session = advanceArena(createArena(interval, cost), snapshots, now, collecting);
    cursor = null;
    confirmReset = false;
  }

  function run(symbol: string) {
    sample = symbol;
    const data = snapshots.find(s => s.asset === symbol && s.interval === interval);
    replay = data ? replayArena(data, now, cost) : null;
    replayError = replay ? "" : data
      ? "Need a fresh snapshot with 21 warm-up bars and a later eligible close."
      : "Wait for a fresh snapshot for this symbol.";
    cursor = null;
  }

  function mode(replayMode: boolean) {
    history = replayMode;
    cost = session.costBps;
    confirmReset = false;
    cursor = null;
    if (history) run(snapshots.find(s => s.asset === scope)?.asset ?? (sample || snapshots[0]?.asset || instruments[0].symbol));
  }

  const arena = $derived(history ? replay : session);
  const group = $derived(history ? sample : scope);
  const assets = $derived(members(group));
  const book = $derived(arena?.books[group]);
  const focus = $derived(strategies[selected]);
  const account = $derived(book?.accounts[selected]);
  const outcomes = $derived(book?.accounts.map(a => closedMetrics(a.closed)) ?? []);
  const operator = $derived(history ? null : compareOperator(session, paper, scope, selected, now));
  const sourceName = (source?: string) => source === "logic" ? "Defined rules" : source === "openai" ? "OpenAI" : "Unknown";
  const slots = $derived(assets.map(asset => ({ asset, slot: arena?.slots[asset.symbol], issue: arena?.issues[asset.symbol] })));
  const tracking = $derived(slots.filter(r => r.slot?.active));
  const nextClose = $derived(Math.min(...tracking.map(r => r.slot!.closeAt)) + interval * 60_000);
  const changes = (i: number) => tracking.filter(({ slot }) => slot!.next[i] !== slot!.held[i]).length;
  const frames = $derived(book?.frames ?? []);
  const end = $derived(frames.length - 1);
  const index = $derived(Math.min(cursor ?? end, end));
  const frame = $derived(frames[index]);
  const baseline = $derived(frames[end]?.net[0] ?? 0);
  const trackedSymbols = $derived(snapshots.filter(s => s.interval === interval).map(s => s.asset));
  const stampShort = (time: number) => stamp(time).slice(5, 19);
  const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });
  function pct(v: number, unit = "%") {
    if (v === 0) return "0.00" + unit;
    return (v > 0 ? "+" : "−") + (Math.abs(v) < .005 ? Math.abs(v).toPrecision(2) : Math.abs(v).toFixed(2)) + unit;
  }

  const series = $derived((selected ? [0, selected] : [0]).map(i => ({
    i, values: frames.map(point => (underwater ? point.drawdown : point.net)[i]),
  })));
  const range = $derived.by(() => {
    const points = series.flatMap(s => s.values);
    const lo = Math.min(0, ...points), hi = Math.max(0, ...points);
    const estimate = Math.max(.0001, (hi - lo) / 4);
    const power = 10 ** Math.floor(Math.log10(estimate));
    const step = ([1, 2, 2.5, 5, 10].find(n => n * power >= estimate) ?? 10) * power;
    const low = lo === hi ? -2 : Math.floor(lo / step);
    const high = lo === hi ? 2 : Math.ceil(hi / step);
    return { lo: low * step, hi: high * step, ticks: Array.from({ length: high - low + 1 }, (_, i) => (low + i) * step) };
  });
  const right = $derived(Math.max(20, width - 70));
  const bottom = $derived(Math.max(40, height - 23));
  const x = (i: number) => 5 + i * (right - 5) / Math.max(1, end);
  const y = (v: number) => 10 + (range.hi - v) * (bottom - 10) / (range.hi - range.lo);
  const steps = $derived(Math.min(end, 6, Math.max(1, Math.floor(right / 78))));
  const ticks = $derived(Array.from({ length: steps + 1 }, (_, i) => Math.round(i * end / Math.max(1, steps))));
  const lines = $derived(series.map(s => ({
    ...s, path: s.values.map((v, i) => (i ? "H" + x(i) + "V" : "M5 ") + y(v)).join(""),
  })));
  function inspect(event: PointerEvent) {
    const at = event.clientX - (event.currentTarget as HTMLElement).getBoundingClientRect().left;
    cursor = Math.min(end, Math.max(0, Math.round((at - 5) * end / (right - 5))));
  }
  function keys(event: KeyboardEvent) {
    switch (event.key) {
      case "Home": cursor = 0; break;
      case "ArrowLeft": case "ArrowDown": cursor = Math.max(0, index - 1); break;
      case "ArrowRight": case "ArrowUp": cursor = Math.min(end, index + 1); break;
      case "Escape": case "End": cursor = null; break;
      default: return;
    }
    event.preventDefault();
  }
</script>

<section class="arena" aria-label="Strategy arena">
  <header>
    <div class="heading">
      <svg width="31" height="31" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="m16 3 13 7-13 7-13-7Z" stroke="var(--accent)" fill="var(--color-brand-primary-soft)" />
        <path d="m3 16 13 7 13-7" stroke="var(--aqua)" /><path d="m3 22 13 7 13-7" stroke="var(--accent)" />
      </svg>
      <div><h2>Strategy arena</h2><small>{interval}m bars · Session only · No orders</small></div>
    </div>
    <div class="toggle" role="group" aria-label="Simulation data">
      <button type="button" aria-pressed={!history} onclick={() => mode(false)}>Live shadow</button>
      <button type="button" aria-pressed={history} onclick={() => mode(true)}>Historical replay</button>
    </div>
    <div class="tools">
      {#if history}
        <select aria-label="Replay symbol" value={sample} onchange={e => run(e.currentTarget.value)}>
          {#each instruments as asset}
            <option value={asset.symbol}>{asset.symbol}{trackedSymbols.includes(asset.symbol) ? "" : " · waiting"}</option>
          {/each}
        </select>
      {:else}
        <select aria-label="Portfolio scope" bind:value={scope} onchange={() => cursor = null}>
          <option value="all">All instruments</option>
          <option value="crypto">Crypto</option>
          <option value="stocks">US stocks</option>
          {#each instruments as asset}<option value={asset.symbol}>{asset.symbol}</option>{/each}
        </select>
      {/if}
      <label>Per side
        <select value={cost} onchange={e => {
          cost = Number(e.currentTarget.value);
          if (history) run(sample);
          else if (!Object.keys(session.slots).length) reset();
          else confirmReset = cost !== session.costBps;
        }}>
          {#each [0, 5, 10, 25, 50, 100] as bps}<option value={bps}>{bps} bp</option>{/each}
        </select>
      </label>
      {#if history}
        <button type="button" onclick={() => run(sample)}>Run again</button>
      {:else}
        <button type="button" onclick={() => confirmReset = true}>Reset</button>
      {/if}
    </div>
  </header>
  {#if !history}<NewsStudy {now} {collecting} {snapshots}/>{/if}
  {#if confirmReset}
    <div class="notice" role="status">
      <p>Start a new shadow session at {cost} bp per side? This clears all simulated portfolios. The current session still uses {session.costBps} bp.</p>
      <button type="button" onclick={reset}>Start over</button>
      <button type="button" onclick={() => { confirmReset = false; cost = session.costBps; }}>Cancel</button>
    </div>
  {/if}
  <div class="summary">
    {#if history}
      <strong>Historical simulation · {sample}</strong>
      <span>{book ? stampShort(frames[0].closeAt) + " → " + stampShort(frames[end].closeAt) + " UTC" : replayError}</span>
    {:else}
      <strong class:warn={!collecting || !tracking.length}>
        {collecting ? tracking.length + " / " + assets.length + " tracking" : "Collection paused"}
      </strong>
      <span>{money(allocation * assets.length)} per portfolio · {money(allocation)} per symbol</span>
      {#if tracking.length}
        <span>{nextClose <= now ? "Awaiting mark" : "Next close"} {stampShort(nextClose)} UTC</span>
      {:else}
        <span>{collecting ? "Waiting for fresh, eligible bars" : "Pending changes canceled"}</span>
      {/if}
    {/if}
  </div>
  <div class="main">
    <div class="board" role="group" aria-label="Select a shadow portfolio">
      <div class="row label"><span>Portfolio</span><span>Net</span><span>Long</span><span>{history ? "Fills" : "Queued"}</span></div>
      {#each strategies as strategy, i}
        {@const net = book?.steps ? frames[end].net[i] : undefined}
        <button type="button" class="row" aria-pressed={selected === i} onclick={() => { selected = i; cursor = null; }}>
          <span>{strategy.name}</span>
          <b class:up={net !== undefined && net > 0} class:down={net !== undefined && net < 0}>
            {net === undefined ? "—" : pct(net)}
          </b>
          <span>{book?.accounts[i].long ?? "—"}</span>
          <span class:queued={!history && changes(i) > 0}>
            {history ? book?.accounts[i].sides ?? "—" : tracking.length ? changes(i) : "—"}
          </span>
        </button>
      {/each}
    </div>
    <div class="focus">
      <div class="line">
        <h3>{focus.name}</h3>
        <div class="toggle" role="group" aria-label="Performance metric">
          <button type="button" aria-pressed={!underwater} onclick={() => underwater = false}>Net return</button>
          <button type="button" aria-pressed={underwater} onclick={() => underwater = true}>Drawdown</button>
        </div>
      </div>
      <p>{focus.rule}</p>
      {#if book?.steps && account && frame}
        <div class="legend">
          {#each [...lines].reverse() as line}
            <span class:bench={!line.i && selected !== 0}><i></i>{strategies[line.i].name} <b>{pct(line.values[index])}</b></span>
          {/each}
        </div>
        <div class="plot" role="slider" tabindex="0" aria-label="Inspect simulated returns by mark"
          aria-valuemin="0" aria-valuemax={end} aria-valuenow={index}
          aria-valuetext={frame.symbol + " " + stamp(frame.closeAt) + " " + pct(lines[lines.length - 1].values[index])}
          bind:clientWidth={width} bind:clientHeight={height}
          onpointermove={inspect} onpointerdown={inspect} onpointerleave={() => cursor = null} onkeydown={keys} onblur={() => cursor = null}>
          <svg width="100%" height="100%" aria-hidden="true">
            <defs>
              <linearGradient id={uid + "-ink"} x1="0" x2="0" y1={underwater ? 1 : 0} y2={underwater ? 0 : 1}>
                <stop offset="0%" stop-color="var(--aqua)" stop-opacity=".17"/>
                <stop offset="100%" stop-color="var(--aqua)" stop-opacity="0"/>
              </linearGradient>
            </defs>
            {#each range.ticks as value}
              <line x1="5" x2={right} y1={y(value)} y2={y(value)} class:zero={value === 0} />
              <text x={width - 2} y={y(value) + 4} text-anchor="end">{Number(value.toFixed(5))}%</text>
            {/each}
            {#each ticks as i}
              <line x1={x(i)} x2={x(i)} y1="10" y2={bottom} />
              <text x={x(i)} y={height - 4} text-anchor={i === 0 ? "start" : "middle"}>
                {book.steps - end + i === 0 ? "Start" : "#" + (book.steps - end + i)}
              </text>
            {/each}
            {#each lines as line}
              {@const chosen = line.i === selected}
              {#if chosen}
                <path d={line.path + " V" + y(0) + " H5Z"} fill={"url(#" + uid + "-ink)"} />
              {/if}
              <path d={line.path} stroke={chosen ? "var(--aqua)" : "var(--accent)"} stroke-width={chosen ? 2 : 1.8}
                stroke-dasharray={chosen ? undefined : "5 4"} fill="none" />
              <circle cx={x(index)} cy={y(line.values[index])} r={chosen ? 4 : 3.5}
                fill={chosen ? "var(--aqua)" : "var(--accent)"} stroke="var(--color-surface-1)" />
            {/each}
            <line class="cursor" x1={x(index)} x2={x(index)} y1="8" y2={bottom} />
          </svg>
        </div>
        <div class="line">
          <small>{frame.symbol} · {stampShort(frame.closeAt)} UTC · {frame.phase}</small>
          <small>{book.steps >= frameLimit ? "Latest " + frameLimit + " of " : ""}{book.steps} symbol marks</small>
        </div>
        <div class="metrics">
          <div><small>Equity</small><b>{money(account.equity)}</b></div>
          <div><small>vs hold</small><b>{selected ? pct(frames[end].net[selected] - baseline, " pp") : "—"}</b></div>
          <div><small>Peak decline</small><b>{pct(-account.worst)}</b></div>
          <div><small>Costs · {account.sides} fills</small><b>{money(account.fees)}</b></div>
        </div>
      {:else}
        <div class="waiting">
          {#if history}
            <h3>Replay unavailable</h3><p>Choose a symbol with fresh observations or return to the shadow session.</p>
          {:else if tracking.length}
            <h3>{changes(selected)} pending {changes(selected) === 1 ? "change" : "changes"}</h3>
            <p>The first completed bar sets a target. Results begin at the next eligible close. Switch to historical replay to inspect earlier closes separately.</p>
          {:else}
            <h3>{collecting ? "Waiting for eligible closes" : "Session paused"}</h3>
            <p>Enable a feed and keep scanning for fresh observations. Each instrument needs 21 consecutive completed bars and a recent ticker.</p>
          {/if}
          <button type="button" onclick={() => mode(!history)}>{history ? "View shadow session" : "Run historical replay"}</button>
        </div>
      {/if}
    </div>
  </div>

  {#if book?.steps && account}
    <section class="section" aria-label="Profit and loss by prior regime">
      <div class="line">
        <h3>Regime attribution</h3>
        <small>Prior regime · Net change including costs</small>
      </div>
      <div class="metrics phases">
        {#each phases as phase}
          {@const n = book.counts[phase]}
          {@const net = account.pnl[phase]}
          <div>
            <small>{phase} · {n} {n === 1 ? "mark" : "marks"}</small>
            <b class:up={net > 0} class:down={net < 0}>{n ? money(net) : "—"}</b>
          </div>
        {/each}
      </div>
    </section>
    <section class="section outcomes" aria-label="Closed trade statistics">
      <div class="line">
        <h3>Closed trades</h3>
        <small>Net of entry and exit costs · Equal weight per trade</small>
      </div>
      {#if outcomes.some(o => o.count)}
        <div class="scroll">
          <table aria-label="Closed trade comparison">
            <thead>
              <tr>
                <th scope="col">Portfolio</th><th scope="col">Closed</th><th scope="col">Win rate</th>
                <th scope="col">Avg win</th><th scope="col">Avg loss</th><th scope="col">Expectancy</th>
                <th scope="col">Mean return</th><th scope="col">Sample SD</th><th scope="col">Mean / SD</th>
              </tr>
            </thead>
            <tbody>
              {#each outcomes as result, i}
                <tr class:active={selected === i}>
                  <th scope="row">
                    <button type="button" aria-pressed={selected === i}
                      onclick={() => { selected = i; cursor = null; }}>{strategies[i].name}</button>
                  </th>
                  <td>{result.count}</td>
                  <td>{result.winRate === null ? "—" : result.winRate.toFixed(1) + "%"}</td>
                  <td>{result.meanWin === null ? "—" : money(result.meanWin)}</td>
                  <td>{result.meanLoss === null ? "—" : money(result.meanLoss)}</td>
                  <td class:up={(result.expectancy ?? 0) > 0} class:down={(result.expectancy ?? 0) < 0}>
                    {result.expectancy === null ? "—" : money(result.expectancy)}
                  </td>
                  <td>{result.meanPct === null ? "—" : pct(result.meanPct)}</td>
                  <td>{result.sd === null ? "—" : result.sd.toFixed(2) + "%"}</td>
                  <td>{result.ratio === null ? "—" : result.ratio.toLocaleString("en-US", { maximumFractionDigits: 2 })}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p>Expectancy is average net dollars per round trip, including flat trades. Mean / SD divides the average net percentage return by its sample standard deviation. It requires at least five exits with nonzero variation. Trades may overlap. This ratio is unannualized and small samples are unreliable.</p>
      {:else}
        <p>Win rate, average net profit and return variability appear after simulated exits. Open positions count toward equity only.</p>
      {/if}
    </section>
  {/if}
  {#if !history}
    <section class="section decisions" aria-label="Operator paper fills and rule changes">
      <div class="line">
        <h3>Operator decisions · {focus.name}</h3>
        <small>Read only · {session.startedAt ? "Since " + stampShort(session.startedAt) + " UTC" : "Waiting for collection"}</small>
      </div>
      {#if operator?.rows.length}
        <div class="metrics phases">
          <div><small>Aligned</small><b>{operator.aligned}</b></div>
          <div><small>Opposite</small><b>{operator.opposite}</b></div>
          <div><small>No rule change</small><b>{operator.unchanged}</b></div>
          <div><small>Unmatched</small><b>{operator.unmatched}</b></div>
        </div>
        <div class="scroll">
          <table aria-label="Approved paper fills compared with previously observed decisions">
            <thead>
              <tr><th>Fill · UTC</th><th>Paper side</th><th>Entry source</th><th>Fill source</th>
                <th>Rule observed · UTC</th><th>Rule side</th><th>Comparison</th></tr>
            </thead>
            <tbody>
              {#each operator.rows as row}
                <tr>
                  <th scope="row">{stampShort(row.at)}</th>
                  <td>{row.symbol} {row.side} · {row.interval}m</td>
                  <td>{row.entry ? sourceName(row.entry) : "Outside window"}</td>
                  <td>{sourceName(row.source)} · {paperNames[row.rule]}{row.model ? " · " + row.model : ""}</td>
                  <td>{row.signalAt ? stampShort(row.signalAt) : "—"}</td>
                  <td>{row.direction ?? "—"}</td>
                  <td class:queued={row.result === "Aligned"}>{row.result}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p>Approved fills from the latest 50 paper receipts. A comparison needs a prior, still-valid signal for the same symbol, interval and completed bar. Missing evidence is unmatched. Only direction is compared. Shadow fills use different timing and prices.</p>
      {:else}
        <p>{operator ? "No approved paper fills in this scope since the session began. Only the latest 50 paper receipts are available." : "A verified paper account is required to compare approved fills with shadow decisions."}</p>
      {/if}
    </section>
    <section class="section">
      <div class="line"><h3>{focus.name} · Positions</h3><small>Current → next close</small></div>
      <div class="slots">
        {#each slots as { asset, slot, issue }}
          <div class="slot">
            <AssetMark symbol={asset.symbol} size={23} />
            <div>
              <strong>{asset.symbol}</strong>
              <small class:warn={!!slot && !slot.active}>{slot?.active ? slot.phase : slot ? "Suspended" : "Waiting"}</small>
            </div>
            <div class="state">
              {#if slot}
                <b class:queued={slot.active && slot.next[selected] !== slot.held[selected]}>
                  {slot.held[selected] ? "Long" : "Cash"}
                  {#if slot.active} → {slot.next[selected] ? "Long" : "Cash"}{/if}
                </b>
                <small title={stamp(slot.closeAt)}>Last {slot.active ? stampShort(slot.closeAt).slice(6) : stampShort(slot.closeAt)} UTC</small>
              {:else}<small>Unallocated</small>{/if}
            </div>
            {#if issue}<p>{issue}</p>{/if}
          </div>
        {/each}
      </div>
    </section>
  {/if}
  {#if account?.latest.length}
    <details>
      <summary>Latest simulated fills · {focus.name} · {account.latest.length} of {account.sides}</summary>
      <div class="scroll">
        <table>
          <thead><tr><th>Symbol</th><th>Side</th><th>Signal · UTC</th><th>Fill close · UTC</th><th>Price</th><th>Cost</th></tr></thead>
          <tbody>
            {#each account.latest as fill}
              <tr>
                <th>{fill.symbol}</th><td>{fill.direction}</td><td>{stampShort(fill.signalAt)}</td>
                <td title={"Recorded " + stamp(fill.recordedAt)}>{stampShort(fill.closeAt)}</td>
                <td>{usd(fill.price)}</td><td>{money(fill.fee)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </details>
  {/if}
  <details>
    <summary>Simulation assumptions</summary>
    <p>Each rule and the benchmark start with {money(allocation)} in cash per symbol. Each slot invests its full balance fractionally or holds cash. Inactive slots stay in cash. Each side costs {arena?.costBps ?? cost} basis points of the slot’s value. Open positions are marked without assuming an exit. There is no leverage, interest, dividend adjustment or tax model.</p>
    <p>Only completed bars with volume can trigger a fill. A signal takes effect at the next eligible consecutive bar’s close, after the prior holding is marked. This is a simulated price, with no guarantee of liquidity. A pause, stale reading or missing bar cancels pending changes. Held positions remain open and reprice at the next valid close. The last available mark remains visible while suspended.</p>
    <p>Each step updates one symbol in observation order. Chart spacing counts marks, not elapsed time. A regime uses the prior 20-bar move divided by total absolute movement. At least +⅓ is rising and at most −⅓ is falling. All other moves are range-bound. Gap includes held exposure during interruptions.</p>
    <p>Live portfolios reset on interval change or page reload. Replay is a separate reconstruction from the available bars, using each close as the assumed signal time. Actual historical observation times are unknown. No results enter the paper account or trigger broker orders.</p>
  </details>
</section>

<style>
  .arena {
    --edge: 1px solid var(--color-border-default);
    --accent: var(--color-brand-primary);
    --aqua: var(--color-chart-secondary);
    --muted: var(--color-text-tertiary);
    --pad: clamp(12px, 1.25vw, 20px);
    container-type: inline-size;
    min-width: 0;
    width: 100%;
    border: var(--edge);
    border-radius: 9px;
    color: var(--color-text-primary);
    background: var(--color-surface-1);
    font: 13px/1.45 var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  header, .heading, .line, .tools, .toggle, .summary, .notice, label, .legend, .legend span, .slot {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  header, .summary, .tools, .notice, .line, .legend { flex-wrap: wrap; }
  header, .summary, .notice, .focus, .section, details { padding: 13px var(--pad); }
  header, .summary, .notice, .line, .legend { justify-content: space-between; }
  header { gap: 10px 18px; }
  .heading { gap: 11px; }
  .heading path { stroke-linejoin: round; stroke-linecap: round; stroke-width: 1.6; }
  h2, h3, p { margin: 0; }
  h2 { font-size: 18px; font-weight: 600; letter-spacing: -.03em; }
  h3 { font: 600 15px var(--font-sans); }
  small, .summary, .label { font: 11px/1.45 var(--font-mono); color: var(--muted); }
  p { color: var(--color-text-secondary); font-size: 12px; line-height: 1.55; }
  button, select {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: var(--edge);
    border-radius: 5px;
    min-height: 32px;
    padding: 5px 10px;
    color: var(--color-text-secondary);
    background: var(--color-surface-2);
    font: 500 12px var(--font-sans);
    cursor: pointer;
  }
  button:hover, select:hover { border-color: var(--color-border-strong); color: var(--color-text-primary); }
  button[aria-pressed="true"] { background: var(--color-brand-primary-soft); color: var(--accent); }
  button:focus-visible, select:focus-visible { outline-offset: -2px; }
  label { gap: 6px; color: var(--muted); font: 12px var(--font-sans); }
  .toggle { gap: 2px; padding: 2px; border: var(--edge); border-radius: 6px; background: var(--color-surface-solid); }
  .toggle button { border: 0; background: transparent; min-height: 28px; padding-inline: 10px; }
  .summary, .notice {
    padding-block: 9px;
    background: var(--color-surface-solid);
    border-block: var(--edge);
    gap: 6px 16px;
  }
  .notice { justify-content: flex-start; }
  .notice p { flex: 1 1 270px; }
  .summary strong, .queued { color: var(--aqua); }
  .summary strong:before { content: ""; display: inline-block; background: currentColor; width: 6px; height: 6px; border-radius: 50%; margin: 0 7px 1px 0; }
  .summary .warn, .warn { color: var(--color-warning); }
  .main { display: grid; grid-template-columns: clamp(360px, 35%, 475px) minmax(0, 1fr); }
  .board { border-right: var(--edge); }
  .row {
    width: 100%;
    display: grid;
    grid-template-columns: 1.65fr 1fr .6fr .75fr;
    text-align: right;
    align-items: center;
    padding: 0 var(--pad);
    gap: 5px;
    min-height: 40px;
    border: 0;
    border-bottom: var(--edge);
    border-radius: 0;
    background: transparent;
    font: 12px var(--font-mono);
  }
  .row:last-child { border-bottom: 0; }
  .row > span:first-child { text-align: left; }
  button.row > span:first-child { font: 500 13px var(--font-sans); }
  button.row[aria-pressed="true"] { box-shadow: inset 2px 0 var(--accent); }
  button.row[aria-pressed="false"]:hover { background: var(--color-surface-2); }
  .label { min-height: 34px; font-size: 10px; text-transform: uppercase; letter-spacing: .055em; }
  b { font: 500 12px/1.45 var(--font-mono); }
  .up { color: var(--color-up); }
  .down { color: var(--color-down); }
  .focus { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .legend { gap: 5px 16px; justify-content: flex-start; }
  .legend span { color: var(--aqua); font-weight: 500; font-size: 12px; }
  .legend .bench { color: var(--accent); }
  i { width: 15px; border-top: 2px solid currentColor; }
  .bench i { border-top-style: dashed; }
  .plot { flex: 1; min-height: 178px; width: 100%; position: relative; cursor: crosshair; touch-action: pan-y; }
  .plot svg { position: absolute; inset: 0; }
  line { stroke: var(--color-border-default); }
  .zero { stroke: var(--color-border-strong); }
  .cursor { stroke: var(--color-text-secondary); stroke-dasharray: 3 3; opacity: .6; }
  text { fill: var(--muted); font: 10px var(--font-mono); user-select: none; }
  .metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; border-top: var(--edge); padding-top: 10px; }
  .metrics > div { display: grid; gap: 3px; align-content: start; }
  .metrics b { font-size: 14px; overflow-wrap: anywhere; }
  .waiting {
    flex: 1;
    display: grid;
    gap: 9px;
    align-content: center;
    justify-items: start;
    padding: 20px 0;
  }
  .waiting h3 { color: var(--aqua); }
  .waiting p { max-width: 56ch; }
  .waiting button { color: var(--accent); margin-top: 4px; }
  .section, details { border-top: var(--edge); }
  .phases { border: 0; gap: 6px; }
  .phases > div { padding: 9px 12px; border-radius: 6px; background: var(--color-surface-solid); }
  .slots { display: grid; gap: 7px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 232px), 1fr)); padding-top: 11px; }
  .slot { padding: 9px 10px; border: var(--edge); border-radius: 6px; flex-wrap: wrap; }
  .slot strong { font-weight: 600; }
  .slot small { display: block; font-size: 10px; }
  .slot p { font-size: 11px; width: 100%; }
  .state { text-align: right; margin-left: auto; }
  .state b { font-size: 11px; }
  details { padding-block: 11px; }
  summary { cursor: pointer; color: var(--accent); font-weight: 500; }
  details p { margin-top: 8px; max-width: 110ch; }
  .scroll { overflow: auto; padding-top: 8px; }
  table { width: 100%; border-spacing: 0; font: 11px var(--font-mono); text-align: right; white-space: nowrap; }
  th, td { padding: 6px 8px; border-top: var(--edge); font-weight: 400; }
  th:first-child { text-align: left; font-weight: 600; }
  thead { color: var(--muted); }
  .outcomes p, .decisions p { margin-top: 8px; color: var(--muted); }
  .decisions .scroll { max-height: 265px; }
  .decisions thead th { position: sticky; top: 0; background: var(--color-surface-1); }
  .outcomes .active { background: var(--color-brand-primary-soft); }
  .outcomes tbody th { padding-block: 0; }
  .outcomes th button { border: 0; background: transparent; padding-inline: 0; }
  .outcomes th:first-child { position: sticky; left: 0; background-color: var(--color-surface-1); }
  .outcomes th button[aria-pressed="true"] { color: var(--accent); }
  @container (max-width: 890px) {
    .main { grid-template-columns: minmax(0, 1fr); }
    .board { border-right: 0; border-bottom: var(--edge); }
    .row { min-height: 34px; }
    .focus { min-height: 330px; }
  }
  @container (max-width: 560px) {
    .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .tools { gap: 6px; }
    .row { min-height: 38px; font-size: 11px; gap: 3px; padding-inline: 9px; }
    .row b { font-size: 11px; }
    button.row > span:first-child { font-size: 12px; }
    .label { font-size: 9px; }
    .toggle button, button, select { min-height: 34px; padding-inline: 7px; }
  }
</style>
