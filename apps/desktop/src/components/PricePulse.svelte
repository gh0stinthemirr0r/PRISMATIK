<script lang="ts">
  import { usd,utc,percent } from "$lib/markets";
  import type { Observation } from "$lib/intelligence";
  let {row}:{row:Observation}=$props();
  let index=$state(-1);
  const chart=$derived.by(()=>{
    const data=row.points;
    if(data.length<2)return null;
    const low=Math.min(...data.map(p=>p.value)),high=Math.max(...data.map(p=>p.value));
    const span=high-low||high*.001;
    const y=(v:number)=>14+173*(high-v)/span;
    const pts=data.map((p,i)=>({...p,x:1000*i/(data.length-1),y:y(p.value)}));
    const path=pts.map((pt,i)=>(!i||pt.time-pts[i-1].time!==row.origin.interval*60?"M":"L")+pt.x+" "+pt.y).join(" ");
    return {pts,path,high,low,span,last:pts.at(-1)!,continuous:!path.slice(1).includes("M")};
  });
  const focus=$derived(chart?.pts[index]??chart?.last);
  function seek(e:PointerEvent){
    const rect=(e.currentTarget as HTMLElement).getBoundingClientRect();
    index=Math.round(Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*((chart?.pts.length??1)-1));
  }
</script>
{#if chart&&focus}
  <div class="plot">
    <div class="axis">
      {#each [0,.25,.5,.75,1] as r}
        <span style:top={(14+173*r)/202*100+"%"}>{usd(chart.high-chart.span*r)}</span>
      {/each}
    </div>
    <div class="area" role="slider" tabindex="0" aria-label="Inspect completed closes" aria-valuemin="1"
      aria-valuemax={chart.pts.length} aria-valuenow={index<0?chart.pts.length:Math.min(index+1,chart.pts.length)}
      aria-valuetext={usd(focus.value)+" · "+utc(focus.time*1000)+" UTC open"}
      onpointermove={seek} onpointerdown={seek} onpointerleave={()=>index=-1}
      onkeydown={e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
        e.preventDefault();index=Math.min(chart!.pts.length-1,Math.max(0,(index<0?chart!.pts.length-1:index)+(e.key==="ArrowLeft"?-1:1)));
      }if(e.key==="Escape")index=-1;}}>
      <svg viewBox="0 0 1000 202" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="pulse-line"><stop stop-color="var(--color-chart-accent)"/><stop offset=".54" stop-color="var(--color-brand-primary)"/><stop offset="1" stop-color="var(--color-chart-secondary)"/></linearGradient>
          <linearGradient id="pulse-fill" x2="0" y2="1"><stop stop-color="var(--color-brand-primary)" stop-opacity=".32"/><stop offset="1" stop-color="var(--color-brand-primary)" stop-opacity="0"/></linearGradient>
        </defs>
        {#each [0,1,2,3,4] as i}<path d={"M0 "+(14+173*i/4)+"h1000M"+i*250+" 0v202"} class="grid"/>{/each}
        {#if chart.continuous}<path d={chart.path+" L1000 202H0Z"} fill="url(#pulse-fill)"/>{/if}
        <path d={chart.path} class="glow" stroke="url(#pulse-line)" stroke-width="5" fill="none"/>
        <path d={chart.path} stroke="url(#pulse-line)" stroke-width="2.2" fill="none" stroke-linejoin="round"/>
        <path d={"M0 "+focus.y+"h1000M"+focus.x+" 0v202"} stroke="var(--color-chart-secondary)" opacity=".6" stroke-dasharray="4 4" fill="none"/>
      </svg>
      <i style:left={focus.x/10+"%"} style:top={focus.y/202*100+"%"}></i>
      {#if index>=0}<output>{utc(focus.time*1000)} UTC open · {usd(focus.value)} · {percent(100*(focus.value/chart.pts[0].value-1))} from first</output>{/if}
      <div class="ticks">
        {#each [0,.25,.5,.75,1] as r}
          {@const point=chart.pts[Math.round(r*(chart.pts.length-1))]}
          <span>{row.origin.interval===60?new Date(point.time*1000).toISOString().slice(5,16).replace("T"," "):utc(point.time*1000).slice(0,5)}</span>
        {/each}
      </div>
    </div>
  </div>
{:else}<p>Collecting completed bars for {row.symbol}…</p>{/if}
<style>
  .plot{height:100%;position:relative;margin-inline:18px;padding:9px 85px 21px 0;font:10px var(--font-mono);color:var(--color-text-tertiary)}
  .area{height:100%;position:relative;cursor:crosshair;touch-action:pan-y}
  svg{width:100%;height:100%;overflow:visible}path{vector-effect:non-scaling-stroke}
  .grid{stroke:var(--color-border-default);opacity:.7;stroke-dasharray:2 3}
  .glow{filter:blur(5px);opacity:.48}
  .ticks{display:flex;justify-content:space-between}
  .axis{position:absolute;right:0;top:9px;bottom:21px;width:82px}
  .axis span{position:absolute;right:0;transform:translateY(-50%)}
  i{position:absolute;transform:translate(-50%,-50%);width:8px;height:8px;border-radius:50%;background:var(--color-chart-secondary);box-shadow:0 0 0 5px color-mix(in srgb,var(--color-chart-secondary) 18%,transparent),0 0 15px var(--color-chart-secondary)}
  output{position:absolute;top:0;left:0;padding:5px 7px;background:var(--color-surface-solid);border-radius:5px;color:var(--color-text-primary);pointer-events:none}
  p{padding:20px;color:var(--color-text-secondary)}
  @media(max-width:670px){.ticks span:nth-child(even){display:none}.plot{padding-right:70px;margin-inline:12px;font-size:9px}}
</style>
