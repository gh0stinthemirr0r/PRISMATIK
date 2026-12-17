<script lang="ts">
  import { topics,newsIds,studyLink,type NewsId } from "$lib/context";
  import { references } from "$lib/references";
  import { rankUS } from "$lib/newsStudy";
  import { stamp } from "$lib/markets";
  let {now,select,topic}:{now:number;select?:(id:NewsId)=>void;topic?:NewsId}=$props();
  const ranked=$derived(rankUS($references,now));
  const icons={
    "gdelt-us-stocks":"M3 3v18h18M6 15l5-6 4 3 6-8M16 4h5v5",
    "gdelt-us-jobs":"M3 7h18v13H3zM8 7V4h8v3M3 11l9 3 9-3M12 12v4",
    "gdelt-us-prices":"M14 3v18m4-14c-7-4-14 4-5 5s2 9-6 5M3 9V3h6M3 3l4 4",
    "gdelt-us-energy":"M14 2 4 14h7l-1 8 10-13h-7z",
    "gdelt-us-tech":"M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
    "gdelt-us-trade":"M3 7h18l-5-5M21 7l-5 5M21 17H3l5 5M3 17l5-5",
    "gdelt-us-weather":"M5 16a4 4 0 1 1 1-8 6 6 0 0 1 12 1 3.5 3.5 0 1 1 0 7H5ZM8 19l-1 2m6-2-1 2m6-2-1 2"
  };
  const choices=$derived([...ranked.map(r=>r.id),...newsIds.filter(id=>!ranked.some(r=>r.id===id))].filter(id=>id!=="gdelt"));
</script>
<section aria-label="Trending in US coverage">
  <div class="line">
    <h3>Trending in US coverage</h3>
    <span>{ranked.length} / 7 comparable {ranked.length?" · "+stamp(ranked[0].bin):""}</span>
    <a href="/workspace/integrations?news=us">Manage news feeds ↗</a>
  </div>
  <div class="topics">
    {#each choices as id}
      {@const row=ranked.find(r=>r.id===id)}
      <a class:active={id===topic} class:surge={row?.elevated} href={studyLink(id)}
        onclick={e=>{if(select&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){e.preventDefault();select(id);}}}>
        <b><svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d={icons[id]}/></svg><span>{topics[id].metric.replace(/^US /,"")}</span></b>
        {#if row}
          <strong>{row.ratio.toFixed(2)}×</strong>
          <span>{row.hits} articles</span>
          <i style:width={100*row.ratio/Math.max(2,ranked[0].ratio)+"%"}></i>
        {:else}
          <span>{$references[id]?.on?"Awaiting interval":"View study ↗"}</span>
        {/if}
      </a>
    {/each}
  </div>
  <small>GDELT · US-based outlets · Ranked by coverage relative to each topic’s own baseline, using the same 15-minute interval. Topics can overlap.</small>
</section>
<style>
  section{background:var(--color-surface-1);border:1px solid var(--color-border-default);border-radius:9px;padding:13px 15px;min-width:0;color:var(--color-text-primary)}
  .topics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,125px),1fr));gap:7px;margin:10px 0}
  .topics a{display:grid;position:relative;gap:6px;padding:10px;color:inherit;border:1px solid var(--color-border-default);border-radius:7px;overflow:hidden;font:12px var(--font-sans)}
  a{text-decoration:none;color:var(--color-brand-primary)}
  .topics a:hover,.topics .active{background:var(--color-brand-primary-soft);border-color:var(--color-brand-primary)}
  .line{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;font:12px var(--font-sans)}
  .line a{margin-left:auto}
  b{display:flex;align-items:center;gap:7px}
  b span{color:inherit;font:inherit;text-transform:capitalize}
  svg{color:var(--color-brand-primary);stroke:currentColor;stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round;fill:none;flex-shrink:0}
  .active svg{color:var(--color-chart-secondary)}
  h3{margin:0;font:600 15px var(--font-sans)}
  strong{font:500 20px var(--font-mono)}
  span,small{font:11px/1.4 var(--font-mono);color:var(--color-text-tertiary)}
  i{height:3px;position:absolute;bottom:0;left:0;background:var(--color-brand-primary)}
  .surge strong{color:var(--color-chart-secondary)}
  .surge i{background:var(--color-chart-secondary)}
</style>
