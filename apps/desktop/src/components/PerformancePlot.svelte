<script lang="ts">
  import { instruments, stamp, percent, type Asset, type Snapshot } from "$lib/markets";
  import { dollars } from "$lib/paper";
  import { compareStrategies } from "$lib/strategy";
  import type { RoundTrip } from "$lib/paperPerformance";
  import { displayIndices, realizedCurves, replayDrawdown, type Curve } from "$lib/performancePlot";
  import MarketScene from "./MarketScene.svelte";

  let {asset,data,interval,trades,hasHistory,select,paperLink,labLink,setup,retry,retryLabel,feedMessage}:{
    asset:Asset; data:Snapshot|null; interval:number; trades:RoundTrip[]; hasHistory:boolean;
    select:(symbol:string)=>void; paperLink:string; labLink:string;
    setup:string; retry:()=>void; retryLabel:string; feedMessage:string;
  }=$props();

  let manual=$state<boolean|null>(null);
  let underwater=$state(false);
  let selected=$state("");
  let cursor=$state<number|null>(null);
  let width=$state(720);
  let height=$state(232);
  // Only default to replay on a genuinely empty book. Filtering out closed
  // trades must never silently replace the selected period with market data.
  const replay=$derived(manual??!hasHistory);
  const history=$derived(replay&&data?compareStrategies(data.bars,interval,10,asset.market):null);
  const colors={hold:"var(--color-text-secondary)",trend:"var(--color-chart-secondary)",
    breakout:"var(--color-brand-primary)",reversion:"var(--color-warning)"};
  const curves=$derived<Curve[]>(replay?(history?.rows??[]).map(r=>({
    id:r.id,label:r.name,ink:colors[r.id],values:underwater?replayDrawdown(r.series):r.series,
  })):realizedCurves(trades,underwater));
  const n=$derived(replay?history?.testBars??0:trades.length);
  const active=$derived(curves.find(c=>c.id===selected)??curves.find(c=>c.id==="trend")??curves[0]);
  const index=$derived(Math.min(cursor??n,n));
  const format=(v:number)=>replay?percent(v):(v>0?"+":"")+dollars(v);
  const time=$derived.by(()=>{
    if(!index)return "Start";
    if(!replay){
      const t=trades[index-1];
      return t.entry.symbol+" · Close "+index+" · "+stamp(t.exit.at).slice(5,16)+" UTC";
    }
    const bar=history&&data?.bars[history.trainBars+index-1];
    return bar?"Bar "+index+" · "+stamp((bar.time+interval*60)*1000).slice(5,16)+" UTC":"";
  });
  const left=8;
  const right=$derived(Math.max(20,width-(replay?69:80)));
  const bottom=$derived(Math.max(32,height-26));
  const x=(i:number)=>left+(right-left)*i/Math.max(1,n);
  const bounds=$derived.by(()=>{
    let low=0,high=0;
    for(const c of curves)for(const v of c.values){low=Math.min(low,v);high=Math.max(high,v);}
    const raw=Math.max(replay ? .001 : 1,(high-low)/4);
    const p=10**Math.floor(Math.log10(raw));
    const delta=p*([1,2,2.5,5,10].find(k=>k*p>=raw)??10);
    const start=low===high?-2:Math.floor(low/delta);
    const stop=low===high?2:Math.ceil(high/delta);
    return {low:start*delta,high:stop*delta,ticks:Array.from({length:stop-start+1},(_,i)=>(i+start)*delta)};
  });
  const y=(value:number)=>12+(bounds.high-value)*(bottom-12)/(bounds.high-bounds.low);
  const axis=(v:number)=>replay?Number(v.toFixed(4))+"%":(v<0?"−":"")+"$"+(Math.abs(v)/100).toLocaleString("en-US",{notation:"compact",maximumFractionDigits:2});
  const steps=$derived(Math.min(n,6,Math.max(1,Math.floor((right-left)/92))));
  const ticks=$derived(Array.from({length:steps+1},(_,i)=>Math.round(n*i/Math.max(1,steps))));
  const paths=$derived(curves.map(c=>{
    const path=displayIndices(c.values,right-left).map(i=>{
      const a=x(i).toFixed(2),b=y(c.values[i]).toFixed(2);
      return i===0?"M"+a+" "+b:replay?"L"+a+" "+b:"H"+a+"V"+b;
    }).join("");
    return {...c,path};
  }));
  const gaps=$derived(history?.gapIndices??[]);
  function inspect(event:PointerEvent){
    const pos=event.clientX-(event.currentTarget as HTMLElement).getBoundingClientRect().left;
    cursor=Math.max(0,Math.min(n,Math.round((pos-left)*n/(right-left))));
  }
  function keys(e:KeyboardEvent){
    switch(e.key){
      case "Home":cursor=0;break;
      case "End":case "Escape":cursor=null;break;
      case "ArrowLeft":case "ArrowDown":cursor=Math.max(index-1,0);break;
      case "ArrowRight":case "ArrowUp":cursor=Math.min(n,index+1);break;
      default:return;
    }
    e.preventDefault();
  }
</script>

<section class="plot" aria-label="Performance curves">
  <header>
    <div class="toggle" role="group" aria-label="Chart data">
      <button aria-pressed={!replay} onclick={()=>{manual=false;cursor=null;}}>Paper results</button>
      <button aria-pressed={replay} onclick={()=>{manual=true;cursor=null;}}>Historical replay</button>
    </div>
    {#if replay}
      <select aria-label="Replay instrument" value={asset.symbol} onchange={e=>select(e.currentTarget.value)}>
        {#each instruments.filter(a=>a.market===asset.market) as item}
          <option value={item.symbol}>{item.symbol}{asset.market==="crypto"?"/USD":""} · {interval}m</option>
        {/each}
      </select>
    {/if}
  </header>
  {#if active&&n}
    <div class="title">
      <div>
        <h2>{replay?(underwater?"Simulated drawdown":"Simulated rule returns"):(underwater?"Realized drawdown by entry":"Realized P&L by entry")}</h2>
        {#if replay&&history}
          <small>{stamp(history.start*1000).slice(5,16)} → {stamp((history.end+interval*60)*1000).slice(5,16)} UTC · Independent of paper filters</small>
        {/if}
      </div>
      <div class="toggle measure" role="group" aria-label="Performance metric">
        <button aria-pressed={!underwater} onclick={()=>underwater=false}>{replay?"Net return":"Net P&L"}</button>
        <button aria-pressed={underwater} onclick={()=>underwater=true}>Drawdown</button>
      </div>
    </div>
    <div class="legend" role="group" aria-label="Highlight a series">
      {#each curves as c}
        <button style:--ink={c.ink} aria-pressed={active.id===c.id} onclick={()=>selected=c.id}>
          <span><i class:dashed={c.id==="hold"}></i>{c.label}</span>
          <b>{format(c.values[index])}</b>
        </button>
      {/each}
    </div>
    <div class="graph" tabindex="0" role="slider" aria-label={replay?"Inspect test bars":"Inspect closed trades"}
      aria-valuemin={0} aria-valuemax={n} aria-valuenow={index} aria-valuetext={time+", "+active.label+" "+format(active.values[index])}
      bind:clientWidth={width} bind:clientHeight={height} onpointerdown={inspect} onpointermove={inspect}
      onpointerleave={()=>cursor=null} onkeydown={keys} onblur={()=>cursor=null}>
      <svg width="100%" height="100%" aria-hidden="true">
        <defs>
          <linearGradient id="result-glow" x1="0" y1={underwater?1:0} x2="0" y2={underwater?0:1}>
            <stop offset="0%" stop-color={active.ink} stop-opacity=".23"/>
            <stop offset="100%" stop-color={active.ink} stop-opacity=".015"/>
          </linearGradient>
        </defs>
        {#each bounds.ticks as v}
          <line x1={left} x2={right} y1={y(v)} y2={y(v)} class:zero={v===0}/>
          <text x={width-3} y={y(v)+4} text-anchor="end">{axis(v)}</text>
        {/each}
        {#each ticks as i}
          <line x1={x(i)} x2={x(i)} y1={12} y2={bottom}/>
          <text x={x(i)} y={height-5} text-anchor={i?"middle":"start"}>{i?(replay?"Bar ":"Close ")+i:"Start"}</text>
        {/each}
        {#each gaps as i}<line class="gap" x1={x(i)} x2={x(i)} y1={12} y2={bottom}/>{/each}
        {#each [...paths].sort((a,b)=>Number(a.id===active.id)-Number(b.id===active.id)) as c}
          {@const focus=c.id===active.id}
          {#if focus}
            <path d={c.path+" L"+right+" "+y(0)+" L"+left+" "+y(0)+" Z"} fill="url(#result-glow)"/>
            <path d={c.path} fill="none" stroke={c.ink} stroke-width="7" stroke-opacity=".08"/>
          {/if}
          <path d={c.path} fill="none" stroke={c.ink} stroke-opacity={focus?1:.78}
            stroke-width={focus?2.2:1.5} stroke-dasharray={c.id==="hold"?"5 4":undefined}/>
        {/each}
        <line x1={x(index)} x2={x(index)} y1={10} y2={bottom} class="pointer"/>
        {#each paths as c}
          <circle cx={x(index)} cy={y(c.values[index])} r={c.id===active.id?4.5:3.5}
            stroke="var(--color-surface-1)" stroke-width="1.5" fill={c.ink}/>
        {/each}
      </svg>
    </div>
    <div class="note"><b>{time}</b>
      {#if replay&&history}
        <span>{history.eligibleBars}/{n} eligible · {history.gaps} gap resets</span>
      {:else}<span>{n} closed · After fees</span>{/if}
    </div>
    <footer>
      {#if replay}
        <span>Historical simulation only · Next open · 10 bp per side · Forced final exit</span>
        <a href={labLink}>Strategy lab ↗</a>
      {:else}
        <span>Each step represents one closed trade. Time between trades varies.</span>
        <a href={paperLink}>Paper desk ↗</a>
      {/if}
    </footer>
  {:else}
    <div class="empty">
      {#if !replay||retryLabel||history}<div class="scene" aria-hidden="true"><MarketScene/></div>{/if}
      <div>
        {#if replay}
          <h2>{history?"More history needed":"Historical replay"}</h2>
          <p>{history?.reason??feedMessage}</p>
          {#if history}<p>Try another instrument or interval. Paper results stay available offline.</p>{/if}
          {#if !data&&asset.market==="stocks"}<a href={setup}>Set up Alpaca IEX ↗</a>{/if}
          {#if retryLabel}<button onclick={retry}>{retryLabel}</button>{/if}
        {:else}
          <h2>No closed trades {hasHistory?"in this filter":"yet"}</h2>
          <p>{hasHistory?"Try all instruments or a longer period.":"Review a paper entry and exit to chart realized results. Open positions stay on the paper desk."}</p>
          <a href={paperLink}>Open paper desk ↗</a>
        {/if}
      </div>
    </div>
  {/if}
</section>

<style>
  .plot{min-width:0;display:flex;flex-direction:column;gap:14px;padding:15px 17px 13px;border:1px solid var(--color-border-default);border-radius:9px;background:radial-gradient(ellipse at 30% 60%,color-mix(in srgb,var(--color-chart-secondary) 4%,transparent),transparent 70%),var(--color-surface-1);}
  header,.title,.note,footer,.legend,.toggle,.legend span{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
  header,.title,.note,footer{justify-content:space-between;}
  h2{font-size:17px;font-weight:600;letter-spacing:-.03em;margin:0;}
  small{display:block;color:var(--color-text-tertiary);font:11px/1.5 var(--font-sans);margin-top:3px;}
  button,select{background:transparent;border:1px solid var(--color-border-default);border-radius:5px;padding:7px 10px;color:var(--color-text-secondary);font:500 12px var(--font-sans);cursor:pointer;}
  select{background:var(--color-surface-1);font-family:var(--font-mono);}
  button:hover,a:hover,select:hover{color:var(--color-brand-primary);}
  .toggle{gap:1px;border-radius:7px;border:1px solid var(--color-border-default);padding:2px;background:var(--color-surface-0);}
  .toggle button{border:0;}
  .toggle [aria-pressed=true]{color:var(--color-text-primary);background:var(--color-surface-3);}
  .measure{background:none;border:none;}
  .measure button{padding:5px 8px;font-size:11px;}
  .measure [aria-pressed=true]{color:var(--color-brand-primary);background:var(--color-brand-primary-soft);}
  .legend button{display:grid;flex:1;justify-items:start;gap:6px;padding:9px 11px;background:var(--color-surface-solid);min-width:max-content;}
  .legend button[aria-pressed=true]{border-color:color-mix(in srgb,var(--ink) 53%,transparent);background:color-mix(in srgb,var(--ink) 7%,var(--color-surface-1));}
  i{width:14px;border-top:2px solid var(--ink);}
  i.dashed{border-top-style:dashed;}
  .legend b{font:550 clamp(14px,1.2vw,18px) var(--font-mono);color:var(--ink);letter-spacing:-.035em;}
  .graph{min-width:0;flex:1;min-height:clamp(202px,27dvh,370px);position:relative;cursor:crosshair;touch-action:pan-y;}
  .graph svg,.scene{position:absolute;inset:0;}
  line{stroke:var(--color-border-default);stroke-width:1;}
  line.zero{stroke:var(--color-border-strong);stroke-width:1.3;}
  line.gap{stroke:var(--color-warning);stroke-dasharray:3 5;}
  line.pointer{stroke:var(--color-text-secondary);stroke-dasharray:3 3;}
  text{font:10px var(--font-mono);fill:var(--color-text-tertiary);}
  path{stroke-linejoin:round;}
  .note,footer{color:var(--color-text-tertiary);font:11px/1.4 var(--font-mono);}
  .note b{color:var(--color-text-secondary);font-weight:500;}
  footer{font-family:var(--font-sans);font-size:12px;border-top:1px solid var(--color-border-default);padding-top:11px;}
  a{font-size:12px;font-weight:550;color:var(--color-brand-primary);text-decoration:none;}
  a:hover{text-decoration:underline;}
  .empty{flex:1;min-height:240px;display:grid;align-items:center;position:relative;isolation:isolate;overflow:hidden;}
  .scene{z-index:-1;left:30%;mask-image:linear-gradient(90deg,transparent,#000 70%);}
  .empty h2{font-size:22px;}
  .empty p{max-width:37ch;line-height:1.6;color:var(--color-text-secondary);}
  .empty button{margin:6px 0;display:block;}
  @media(max-width:740px){
    .plot{padding:11px;gap:11px;}
    .legend button{flex-basis:45%;padding:8px;gap:5px;}
    .scene{opacity:.4;}
    h2{font-size:15px;}
    .toggle button,select{padding:6px;font-size:11px;}
  }
</style>
