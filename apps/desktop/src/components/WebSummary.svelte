<script lang="ts">
  import { stamp } from "$lib/markets";
  import type { WebReport } from "$lib/webResearch";
  let { report }:{report:WebReport}=$props();
</script>
<article>
  <strong>{report.symbol} · {report.activity==="routine"?"Routine coverage":report.activity==="event_risk"?"Event risk · Hold":"Uncertain · Hold"}</strong>
  <p>{#each report.parts as item}{#if item.url} <a href={item.url} target="_blank" rel="noopener noreferrer" title={item.title}>[{item.text} ↗]</a> {:else}{item.text}{/if}{/each}</p>
  <small>{report.model} · {stamp(report.observedAt)} · Verify sources before relying on this analysis.</small>
</article>
<style>
  article{font:13px/1.52 var(--font-sans);overflow-wrap:anywhere;color:var(--color-text-primary)}
  p{white-space:pre-wrap;margin:.5em 0}
  a{color:var(--color-brand-primary);font-weight:600;text-decoration:underline}
  small{font-size:11px;color:var(--color-text-secondary)}
</style>
