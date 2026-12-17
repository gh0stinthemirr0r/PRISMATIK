<script lang="ts">
  import { stamp } from "$lib/markets";
  import {
    minimumHistory, minimumTests, newsReliability, type ReliabilityObservation,
  } from "$lib/newsReliability";

  let { observations, horizon, symbol }: {
    observations: readonly ReliabilityObservation[]; horizon: number; symbol: string;
  } = $props();
  const groups = [
    ["all", "All"], ["multiple", "Multiple sources"], ["one", "Single source"],
  ] as const;
  const methods = [
    ["feed", "Other feed activity", "var(--color-chart-secondary)"],
    ["price", "Prior price move", "var(--color-brand-primary)"],
    ["overall", "All paired events", "var(--color-text-secondary)"],
  ] as const;
  let picked = $state<typeof groups[number][0]>("all");
  const report = $derived(newsReliability(observations, horizon));
  const active = $derived(report.status === "ready" && report.samples[picked] ? picked : "all");
  const sample = $derived(report.status === "ready" ? report.samples[active] : null);
  const pct = (v: number) => (v * 100).toFixed(1) + "%";
</script>

<section aria-label="Historical news reliability">
  <header>
    <div>
      <small>Historical test · {symbol} · {horizon} min</small>
      <h4>How often did price move at least 0.5%?</h4>
    </div>
    {#if report.status === "ready"}
      <div class="picker" role="group" aria-label="Historical test sample">
        {#each groups as [key, label]}
          <button type="button" aria-pressed={active === key} disabled={!report.samples[key]}
            onclick={() => picked = key}>{label} <span>{report.counts[key]}</span></button>
        {/each}
      </div>
    {/if}
  </header>
  {#if report.status === "invalid"}
    <p role="status">Comparison unavailable. {report.reason}</p>
  {:else}
    {#if report.status === "ready" && sample}
      <div class="comparison">
        <div class="outcome">
          <div class="rate"><b>{pct(sample.rate)}</b> {sample.hits} of {sample.n} windows</div>
          <div class="scale" aria-hidden="true">
            <i style:left={sample.low * 100 + "%"} style:width={(sample.high - sample.low) * 100 + "%"}></i>
            <span style:left={sample.rate * 100 + "%"}></span>
          </div>
          <div class="range"><span>0%</span><span>95% range {pct(sample.low)}–{pct(sample.high)}</span><span>100%</span></div>
        </div>
        <div>
          <div class="row labels"><span>Grouping</span><span>Mean rate¹</span><span>Brier ↓</span></div>
          {#each methods as [key, title, color]}
            {@const measurement = sample.scores[key]}
            <div class="row" style:--ink={color}>
              <span>{title}</span>
              <span>{pct(measurement.mean)}</span>
              <span class="score">
                <span class="track" aria-hidden="true"><i style:width={measurement.brier * 100 + "%"}></i></span>
                {measurement.brier.toFixed(4)}
              </span>
            </div>
          {/each}
        </div>
      </div>
      <p>¹ Mean of prior rates at the test events. Lower Brier scores indicate smaller errors on these same windows.</p>
      <p class="split">First test {stamp(report.split.at)} · {report.training.n} earlier outcomes known · Last selected result {stamp(sample.lastResolved)}</p>
    {:else}
      <div class="waiting">
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d="M2 5h7m6 0h7M2 12h2m6 0h12M2 19h12m6 0h2"/>
          <circle cx="12" cy="5" r="2.5"/><circle cx="7" cy="12" r="2.5"/><circle cx="17" cy="19" r="2.5"/>
        </svg>
        <div>
          <b>{report.split ? "More test windows needed" : "More paired history needed"}</b>
          <p>Each group needs {minimumHistory} previously known outcomes. Scores appear after {minimumTests} later tests with a prior return available at receipt.</p>
        </div>
      </div>
      <div class="progress">
        {#each [["Single source", report.training.one], ["Multiple sources", report.training.multiple],
          ["Prior <0.5%", report.training.small], ["Prior ≥0.5%", report.training.large], ["Tests", report.counts.all]] as item, i}
          {@const target = i === 4 ? minimumTests : minimumHistory}
          <div>
            <span>{item[0]}</span><b>{item[1]} / {target}</b>
            <span class="track" aria-hidden="true"><i style:width={Math.min(100, Number(item[1]) / target * 100) + "%"}></i></span>
          </div>
        {/each}
      </div>
    {/if}
    <details>
      <summary>Timing and limits · {report.matched} paired · {report.missing} missing prior returns · {report.overlap} too close</summary>
      <p>Both directions count. Multiple sources means another feed family was active in the preceding hour. Feeds may repeat the same event. Co-occurrence cannot verify a report or explain a price move.</p>
      <p>Keep events at least {horizon} minutes apart, earliest first. The prior price comparison groups events by whether the earlier absolute move also reached 0.5%. All three comparisons use the same paired events.</p>
      <p>At each event, use only outcomes received strictly earlier. After {minimumHistory} such cases in each feed group and each prior price group, test the next event and keep expanding the history. Each rate uses (hits + 1) / (cases + 2). Brier scores average squared errors on a 0–1 scale. Each displayed sample needs {minimumTests} tests.</p>
      <p>The 95% Wilson range describes the observed frequency. Related events can make this range too narrow. Missing data and selection can bias the results. Historical comparisons do not predict future moves.</p>
    </details>
  {/if}
</section>

<style>
  section {
    --edge: 1px solid var(--color-border-default);
    --cool: var(--color-chart-secondary);
    --text: var(--color-text-secondary);
    --ink: var(--cool);
    container-type: inline-size;
    min-width: 0;
    border: var(--edge);
    border-radius: 8px;
    padding: clamp(12px, 1.1vw, 18px);
    color: var(--color-text-primary);
    background: var(--color-surface-1);
    font: 12px/1.45 var(--font-sans);
  }
  header, .picker, .rate, .range, .score, .waiting { display: flex; align-items: center; gap: 8px; }
  header, .rate, .range { justify-content: space-between; flex-wrap: wrap; }
  h4 { font: 600 15px/1.4 var(--font-sans); margin: 2px 0 0; letter-spacing: -.02em; }
  p { margin: 5px 0 0; color: var(--text); }
  small, .split, .range, .rate, .row, button span, .progress b { font: 11px/1.4 var(--font-mono); color: var(--text); }
  small { text-transform: uppercase; color: var(--cool); font-size: 10px; letter-spacing: .08em; }
  .picker { flex-wrap: wrap; gap: 2px; }
  button { font: 500 12px var(--font-sans); background: transparent; color: var(--text); border: 1px solid transparent; padding: 6px 8px; border-radius: 5px; cursor: pointer; }
  button span { margin-left: 3px; color: inherit; }
  button:disabled { opacity: .6; cursor: default; }
  button:enabled:hover { background: var(--color-surface-2); }
  button[aria-pressed=true] { border-color: var(--color-brand-primary); color: var(--color-brand-primary); background: var(--color-brand-primary-soft); }
  .comparison { display: grid; grid-template-columns: minmax(0, .85fr) minmax(0, 1.2fr); gap: 24px; align-items: center; margin: 12px 0; }
  .outcome { padding: 12px 15px; border: var(--edge); border-radius: 6px; background: var(--color-surface-0); }
  .rate b { color: var(--color-text-primary); font: 500 23px/1.1 var(--font-mono); letter-spacing: -.04em; }
  .track, .scale { display: block; position: relative; height: 5px; border-radius: 3px; background: var(--color-border-default); }
  i { display: block; position: absolute; height: 100%; background: var(--ink); border-radius: inherit; }
  .scale { margin: 16px 3px 10px; height: 3px; }
  .scale span { position: absolute; top: 50%; transform: translate(-50%,-50%); width: 9px; height: 9px; border-radius: 50%; background: var(--cool); box-shadow: 0 0 0 2px var(--color-surface-0); }
  .range { font-size: 10px; gap: 5px; }
  .row { display: grid; grid-template-columns: minmax(96px, 1fr) 76px minmax(80px, 1.2fr); gap: 8px; text-align: right; padding: 4px 0; }
  .row > :first-child { text-align: left; font: 500 12px var(--font-sans); color: var(--ink); }
  .labels, .labels > :first-child { color: var(--text); font: 11px var(--font-sans); }
  .labels { border-bottom: var(--edge); }
  .score { color: var(--color-text-primary); }
  .score .track { flex: 1; }
  .waiting { margin: 13px 0; gap: 12px; }
  .waiting svg { color: var(--cool); flex-shrink: 0; }
  .waiting p { margin: 2px 0 0; }
  .progress { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(140px,100%), 1fr)); gap: 10px 17px; }
  .progress div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 5px; color: var(--text); }
  .progress .track { width: 100%; height: 3px; }
  .progress div:last-child { --ink: var(--color-brand-primary); }
  details { border-top: var(--edge); padding-top: 9px; margin-top: 12px; }
  summary { color: var(--color-brand-primary); cursor: pointer; }
  @container (max-width: 705px) {
    .comparison { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  }
  @container (max-width: 338px) {
    .score .track, .range > :first-child, .range > :last-child { display: none; }
    .row { grid-template-columns: 1fr 64px 50px; gap: 4px; }
    .score { justify-content: flex-end; }
    .outcome { padding: 10px; }
  }
</style>
