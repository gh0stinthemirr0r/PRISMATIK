<script lang="ts">
  import { compact, stamp, usd, type Bar } from "$lib/markets";

  let { data, interval, candles, symbol, averages, external, inspect }: {
    data: Bar[]; interval: number; candles: boolean; symbol: string;
    averages:boolean; external:number|null; inspect:(t:number|null)=>void;
  } = $props();

  let width = $state(640);
  let height = $state(320);
  let zoom = $state(0);
  let anchor = $state<number | null>(null);
  let cursor = $state<number | null>(null);
  let pinned = $state<number | null>(null);
  const count = $derived(Math.max(1,Math.min(data.length, Math.round(Math.min(148, Math.max(46, width / 7.6)) * 1.55 ** zoom))));
  const end = $derived(anchor == null ? data.length : Math.max(count, data.findLastIndex(b => b.time <= anchor!) + 1));
  const bars = $derived(data.slice(end-count, end));
  const left = 7;
  const right = $derived(Math.max(90, width - 79));
  const step = $derived((right-left)/Math.max(1,bars.length));
  const base = $derived(height - 26);
  const floor = $derived(base * .78);
  const studies = $derived(averages?[9,21].map(n=>{
    const line=bars.map((bar,i)=>{
      const start=end-count+i+1-n;
      if(start<0||bar.time-data[start].time!==(n-1)*interval*60)return null;
      return data.slice(start,start+n).reduce((sum,b)=>sum+b.close,0)/n;
    });
    return {n,line,color:n===9?"var(--color-chart-secondary)":"var(--color-warning)"};
  }):[]);
  const values=$derived(studies.flatMap(s=>s.line.filter((v):v is number=>v!==null)));
  const max = $derived(Math.max(...bars.map(b => b.high),...values));
  const min = $derived(Math.min(...bars.map(b => b.low),...values));
  const spread = $derived(Math.max(max - min, max*.00001));
  const peak = $derived(Math.max(.001,...bars.map(b => b.volume)));
  const x = (i: number) => left + step * (i+.5);
  const y = (n: number) => 16 + (max - n) / spread * (floor-22);
  const paths = $derived.by(()=>{
    const groups: {start:number;end:number;line:string}[]=[];
    for (const [i,bar] of bars.entries()) {
      if (!i || bar.time-bars[i-1].time>interval*60) groups.push({start:i,end:i,line:""});
      const group=groups.at(-1)!;
      group.line+=(group.line?"L":"M")+x(i)+" "+y(bar.close);
      group.end=i;
    }
    return groups;
  });
  const pinnedIndex = $derived(bars.findIndex(b=>b.time===pinned));
  const linked = $derived(bars.findIndex(b=>b.time===external));
  const active = $derived(pinnedIndex>=0 ? pinnedIndex :
    cursor === null ? -1 : Math.min(bars.length-1,Math.max(0,cursor)));
  const index = $derived(linked>=0 ? linked : active>=0 ? active : bars.length-1);
  $effect(()=>inspect(active<0?null:bars[active].time));
  const selected = $derived(bars[index]);
  const overview = $derived.by(()=>{
    const values = data.map(b=>b.close);
    const high = Math.max(...values);
    const range = Math.max(.000001,high-Math.min(...values));
    return values.map((v,i)=>((i+.5)/values.length*1000).toFixed(2)+","+(5+(high-v)/range*26).toFixed(2)).join(" ");
  });
  const extent = $derived(100*count/data.length);
  const offset = $derived(100*(end-count)/data.length);
  const marks = $derived(Math.min(bars.length, Math.max(2,Math.floor((right-left)/115))));
  const label = (b:Bar) => new Date(b.time*1000).toISOString().slice(5,16).replace("T"," ");
  function reset() { cursor=null; pinned=null; }
  function seek(target:number) {
    anchor = target === data.length ? null : data[target-1].time;
    reset();
  }
  function pan(amount:number) {
    seek(Math.min(data.length,Math.max(count,end+Math.round(amount*count))));
  }
  function changeZoom(delta:number) {
    zoom += delta;
    reset();
  }
  function locate(e:PointerEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.max(0, Math.min(bars.length-1, Math.floor((e.clientX-r.left-left)/step)));
  }
</script>

<div class="summary">
  <time>{stamp(selected.time * 1000).slice(5,16)} UTC</time>
  {#each [["O",selected.open],["H",selected.high],["L",selected.low],["C",selected.close]] as pair}
    <span>{pair[0]} <b style:color={selected.close>=selected.open?"var(--color-up)":"var(--color-down)"}>{usd(Number(pair[1])).slice(1)}</b></span>
  {/each}
  <span>Vol <b>{compact(selected.volume)}</b></span>
  {#each studies as study}
    <span title={study.n+"-bar simple moving average at the cursor"} style:color={study.color}>MA{study.n} {study.line[index]===null?"—":usd(study.line[index]!).slice(1)}</span>
  {/each}
</div>
<div class="chart" bind:clientWidth={width} bind:clientHeight={height}
  role="slider" tabindex="0" aria-label={symbol + " price history. Arrow keys inspect bars. Escape returns to the last bar."}
  aria-valuemin={1} aria-valuemax={bars.length} aria-valuenow={index+1}
  aria-valuetext={stamp(selected.time*1000) + " close " + usd(selected.close) + " volume " + compact(selected.volume)}
  onpointermove={e=>{if(!pinned) cursor=locate(e)}}
  onpointerdown={e=>{
    const pick = bars[locate(e)].time;
    pinned = pinned===pick ? null : pick;
    cursor = null;
  }}
  onpointerleave={()=>{if(!pinned) reset()}}
  onblur={reset}
  onkeydown={e=>{
    if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Escape","Home","End"].includes(e.key)) return;
    e.preventDefault();
    if(e.key==="Escape") return reset();
    const next = e.key==="Home" ? 0 : e.key==="End" ? bars.length-1 :
      Math.min(bars.length-1, Math.max(0,index + (["ArrowLeft","ArrowDown"].includes(e.key) ? -1 : 1)));
    pinned=bars[next].time;
    cursor=null;
  }}>
  <svg width="100%" height="100%" aria-hidden="true">
    <defs>
      <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="var(--color-brand-primary)" stop-opacity=".37"/>
        <stop offset=".65" stop-color="var(--color-chart-accent)" stop-opacity=".12"/>
        <stop offset="1" stop-color="var(--color-chart-secondary)" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="glow">
        <stop stop-color="var(--color-chart-secondary)"/>
        <stop offset=".5" stop-color="var(--color-chart-accent)"/>
        <stop offset="1" stop-color="var(--color-brand-primary)"/>
      </linearGradient>
    </defs>
    {#each [0,.25,.5,.75,1] as fraction}
      {@const price = max-spread*fraction}
      <path class="grid" d={"M0 "+y(price)+"H"+right} />
      {#if Math.abs(y(price) - y(selected.close)) > 16}
        <text x={width-6} text-anchor="end" y={y(price)+4}>{usd(price).slice(1)}</text>
      {/if}
    {/each}
    {#each Array(marks) as _,m}
      {@const i = Math.round(m*(bars.length-1)/Math.max(1,marks-1))}
      <path class="grid" d={"M"+x(i)+" 0V"+base} />
      <text x={x(i)} y={height-6} text-anchor={m===0?"start":m===marks-1?"end":"middle"}>
        {width<455 ? label(bars[i]).slice(interval===60?0:6,interval===60?5:11) : label(bars[i])}
      </text>
    {/each}
    {#if !candles}
      {#each paths as segment}
        {#if segment.start===segment.end}
          <circle cx={x(segment.start)} cy={y(bars[segment.start].close)} r="2" fill="var(--color-brand-primary)"/>
        {:else}
          <path fill="url(#area)" d={segment.line+"L"+x(segment.end)+" "+base+"H"+x(segment.start)+"Z"}/>
          <path class="stroke" stroke-width="5" opacity=".12" d={segment.line}/>
          <path class="stroke" stroke-width="2" d={segment.line}/>
        {/if}
      {/each}
    {/if}
    {#each bars as b,i}
      {@const color = b.close>=b.open ? "var(--color-up)" : "var(--color-down)"}
      {@const volume = (base-floor-6)*b.volume/peak}
      {@const size = Math.max(1,step*.72)}
      {#if candles}
        <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={color} stroke-width="1.05"/>
        <rect fill={color} x={x(i)-size/2} width={size} y={y(Math.max(b.open,b.close))} height={Math.max(1,Math.abs(y(b.open)-y(b.close)))}/>
      {/if}
      <rect fill={color} opacity={index===i ? .95 : .52} x={x(i)-size/2} y={base-volume} width={size} height={volume}/>
      {#if i>0 && b.time-bars[i-1].time>interval*60}
        <path d={"M"+(x(i)-step/2)+" 0V"+base} stroke="var(--color-text-tertiary)" opacity=".5" stroke-dasharray="2 6"/>
      {/if}
    {/each}
    {#each studies as study}
      <path stroke={study.color} fill="none" stroke-opacity=".9" stroke-width="1.4" stroke-linejoin="round"
        d={study.line.map((v,i)=>v==null?"":(study.line[i-1]==null?"M":"L")+x(i)+" "+y(v)).join("")}/>
    {/each}
    {#if active>=0 || linked>=0}
      <line x1={x(index)} x2={x(index)} y1="0" y2={base} stroke="var(--color-text-secondary)" stroke-dasharray="3 3"/>
    {/if}
    <line x1="0" x2={right} y1={y(selected.close)} y2={y(selected.close)} stroke="var(--color-brand-primary)" stroke-dasharray="3 4" opacity=".62"/>
    <circle cx={x(index)} cy={y(selected.close)} r="9" fill="var(--color-brand-primary)" opacity=".22"/>
    <circle cx={x(index)} cy={y(selected.close)} r="3.5" stroke="var(--color-surface-solid)" fill="var(--color-brand-primary)"/>
    <rect x={right} width="78" height="21" rx="4" y={y(selected.close)-10} fill="var(--color-brand-primary)"/>
    <text class="selected" x={right+39} y={y(selected.close)+4} text-anchor="middle">{usd(selected.close).slice(1)}</text>
  </svg>
</div>
<div class="controls">
<div class="navigator" style:--extent={extent+"%"} style:--offset={offset+"%"}>
  <svg width="100%" height="100%" viewBox="0 0 1000 36" preserveAspectRatio="none" aria-hidden="true">
    <polygon points={"0,36 "+overview+" 1000,36"} fill="var(--color-chart-accent)" opacity=".15"/>
    <polyline points={overview} fill="none" stroke="var(--color-chart-secondary)" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
  </svg>
  <div class="window"></div>
  <input type="range" min={count} max={data.length} step="1" value={end}
    disabled={data.length===count} aria-label="Visible history window"
    aria-valuetext={stamp(bars[0].time*1000)+" to "+stamp(bars.at(-1)!.time*1000)}
    title="Drag to move through history" oninput={e=>seek(e.currentTarget.valueAsNumber)}/>
</div>
<div class="foot">
  <div>
    <button aria-label="Earlier bars" disabled={end<=count} onclick={()=>pan(-.5)}>‹</button>
    <button aria-label="Later bars" disabled={end>=data.length} onclick={()=>pan(.5)}>›</button>
    <button aria-label="Zoom out" disabled={count>=data.length} onclick={()=>changeZoom(1)}>−</button>
    <button aria-label="Zoom in" disabled={count<=23} onclick={()=>changeZoom(-1)}>+</button>
    <button class="latest" onclick={()=>{anchor=null; zoom=0;reset()}}>Reset</button>
  </div>
</div>
</div>
<style>
  .summary,.foot,.foot div { display:flex; align-items:center; }
  .summary,.foot { font: 11px var(--font-mono); color:var(--color-text-tertiary); }
  .summary { gap:3px 11px; flex-wrap:wrap; min-height:22px; margin:6px 0; font-size:10.5px; }
  .summary b,time { font-weight:400; color:var(--color-text-secondary); }
  .chart { position:relative; flex:1; min-height:218px; cursor:crosshair; touch-action:pan-y; user-select:none; }
  .controls { display:flex; gap:12px; align-items:center; margin-top:6px; }
  .navigator { flex:1; position:relative; border-radius:4px; background:var(--color-surface-solid); height:28px; overflow:hidden; }
  .window { position:absolute; inset:0 auto 0 var(--offset); width:var(--extent); border:1px solid color-mix(in srgb,var(--color-brand-primary) 65%,transparent); border-radius:5px; background:color-mix(in srgb,var(--color-brand-primary) 9%,transparent); box-shadow:0 0 0 2000px color-mix(in srgb,var(--color-surface-0) 55%,transparent); }
  .window::before,.window::after { content:""; position:absolute; inset:10px auto 10px 3px; width:2px; background:var(--color-brand-primary); border-radius:2px; }
  .window::after { left:auto; right:3px; }
  .navigator input { position:absolute; inset:0; cursor:ew-resize; opacity:0; margin:0; width:100%; height:100%; appearance:none; }
  .navigator input::-webkit-slider-thumb { appearance:none; width:var(--extent); height:36px; }
  .navigator input::-moz-range-thumb { width:var(--extent); height:36px; }
  .navigator input:disabled { cursor:default; }
  .navigator:focus-within { outline:2px solid var(--color-brand-primary); outline-offset:2px; }
  svg { position:absolute; inset:0; overflow:visible; }
  .grid { fill:none; stroke:var(--color-border-default); stroke-dasharray:3 4; }
  .stroke { fill:none; stroke:url(#glow); stroke-linejoin:round; stroke-linecap:round; }
  text { font: 10.5px var(--font-mono); fill:var(--color-text-tertiary); }
  .selected { font-weight:600; fill:var(--color-surface-solid); }
  .foot { justify-content:space-between; gap:8px; }
  .foot div { gap:4px; }
  button { width:26px; height:27px; color:var(--color-text-secondary); background:var(--color-surface-solid); border:1px solid var(--color-border-default); border-radius:4px; cursor:pointer; font:16px var(--font-sans); }
  button:hover:enabled { border-color:var(--color-brand-primary); }
  button:disabled { opacity:.4; cursor:default; }
  .latest { font-size:11px; width:46px; }
  @media(min-width:961px) and (max-height:775px){.chart{min-height:191px;}.summary{margin-block:2px;}}
  @media(max-width:520px){ .summary {font-size:10px;} .chart {min-height:250px;} }
</style>
