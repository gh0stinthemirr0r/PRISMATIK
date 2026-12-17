<script lang="ts">
  import { page } from "$app/state";
  import { deskLink, researchLink, selected } from "./selection";
  let { active = "crypto" }: { active?: string } = $props();
  const light = $props.id();
  const desk = $derived(page.route.id==="/workspace");
  const spatial = $derived(page.url.searchParams.get("view")==="surface");
  const lists = $derived(page.url.searchParams.get("view")==="watchlists");
  const lab = $derived(page.url.searchParams.get("view")==="strategy");
  const scanner = $derived(page.url.searchParams.get("view")==="scanner");
  const paper = $derived(["paper","performance"].includes(page.url.searchParams.get("view")??""));
  const command = $derived(page.url.searchParams.get("view")==="command" || !page.url.searchParams.has("market")&&!page.url.searchParams.has("view"));
  const arena = $derived(page.url.searchParams.get("view")==="arena");
  const news = $derived(page.url.searchParams.get("view")==="news");
  const risk = $derived(page.url.searchParams.get("view")==="risk");
  const items = $derived([
    {label:"Home", href:deskLink($selected)+"&view=command",active:desk&&command,icon:"M3 3h10v10H3zM17 3h4v10h-4zM3 17h18v4H3z"},
    {label:"Markets", href:deskLink($selected), active:desk&&!spatial&&!lab&&!paper&&!scanner&&!command&&!arena&&!risk&&!news&&!lists, icon:"M3 3v18h18M7 14l4-5 4 3 6-7M17 5h4v4"},
    {label:"Lists",href:deskLink($selected)+"&view=watchlists",active:desk&&lists,icon:"M4 4h16v16H4zM8 8h.5M12 8h4M8 12h.5M12 12h4M8 16h.5M12 16h4"},
    {label:"News", href:"/workspace?market=stocks&asset=SPY&interval=15&view=news&study=gdelt-us-stocks",active:desk&&news,icon:"M5 20h14a2 2 0 0 0 2-2V4H6v14a2 2 0 0 1-4 0V8h4M9 8h9M9 12h3v4H9zM15 12h3m-3 4h3"},
    {label:"3D View", href:deskLink($selected,$selected.market,true), active:desk&&spatial, icon:"M12 2 22 7.5v10L12 23 2 17.5v-10ZM2 7.5l10 5.4 10-5.4M12 23V13m-5-8 10 5.3"},
    {label:"Strategy", href:deskLink($selected)+"&view=strategy", active:desk&&lab,icon:"M8 3h8m-6 0v7L3 20q-.5 1 1 1h16q1.5 0 1-1l-7-10V3M7 15h10"},
    {label:"Scanner",href:deskLink($selected)+"&view=scanner",active:desk&&scanner,icon:"M21.4 8.7A10 10 0 1 1 15.3 2.6M17.8 10.6a6 6 0 1 1-4.4-4.4M12 12l9-9M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0"},
    {label:"Arena", href:deskLink($selected)+"&view=arena",active:desk&&arena,icon:"M3 18l5-8 5 4 8-11M3 5l4 2M16 16l5 3M3 21h18"},
    {label:"Risk", href:deskLink($selected)+"&view=risk",active:desk&&risk,icon:"M12 2 21 6v6q-1 6-9 10Q4 18 3 12V6ZM8 12l3 3 5-6"},
    {label:"Paper", href:deskLink($selected)+"&view=paper", active:desk&&paper,icon:"M6 3h12a2 2 0 0 1 2 2v16l-4-2-4 2-4-2-4 2V5a2 2 0 0 1 2-2ZM8 8h8m-8 5 3 2 5-5"},
    {label:"Macro", href:researchLink("macro",$selected), active:active==="macro",icon:"M2 12h20M12 2c6 5 6 15 0 20M12 2c-6 5-6 15 0 20M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0"},
    {label:"Filings", href:researchLink("filings",$selected), active:active==="filings",icon:"M5 2h9l5 5v15H5zM14 2v6h5m-10 4h6m-6 4h5"},
    {label:"Feeds",href:"/workspace/integrations",active:active==="integrations", icon:"M8 2v6m8-6v6M5 8h14v2a7 7 0 1 1-14 0zm7 9v5"},
  ]);
</script>

<nav aria-label="Workspace experiences">
  <svg class="paint" width="0" height="0" aria-hidden="true">
    <defs>
      <linearGradient id={light} x2=".75" y2="1">
        <stop stop-color="var(--light-core)"/>
        <stop offset=".54" stop-color="color-mix(in srgb,var(--light-ray) 80%,var(--light-core))"/>
        <stop offset="1" stop-color="color-mix(in srgb,var(--light-scatter) 62%,var(--light-core))"/>
      </linearGradient>
    </defs>
  </svg>
  {#each items as item}
    <a href={item.href} title={item.label==="Feeds"?"Integrations":item.label}
       aria-label={item.label==="Feeds"?"Integrations":item.label} aria-current={item.active?"page":undefined}>
      <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true">
        <path d={item.icon} stroke={item.active ? "url(#" + light + ")" : undefined}/>
      </svg>
      {item.label}
    </a>
  {/each}
</nav>

<style>
  nav { display:flex; flex-direction:column; padding:10px 6px; gap:clamp(2px,.55vh,8px); overflow:auto; max-height:calc(100dvh - 55px); scrollbar-width:none; }
  .paint { position:absolute; }
  a { position:relative; padding:0; text-decoration:none; color:var(--color-text-secondary); border:0; border-radius:7px; background:transparent;
    font:500 10.5px var(--font-sans); display:flex; align-items:center; justify-content:center; flex-direction:column; gap:5px; height:clamp(44px,7vh,55px);flex:none; cursor:pointer; }
  svg { fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round; }
  a:hover, a:focus-visible { background:var(--color-surface-2);color:var(--color-text-primary); }
  a:hover svg, a:focus-visible svg { color:var(--color-brand-primary); }
  a[aria-current] {
    color:var(--color-text-primary);
    font-weight:600;
    isolation:isolate;
    background:
      radial-gradient(ellipse at 0 36%,color-mix(in srgb,var(--light-ray) 17%,transparent), transparent 62%),
      linear-gradient(130deg,var(--color-surface-solid),color-mix(in srgb,var(--light-split) 14%,var(--color-surface-solid))) padding-box;
    box-shadow:0 0 18px -6px color-mix(in srgb,var(--light-split) calc(58% * var(--light-power)),transparent);
  }
  a[aria-current] svg {
    stroke-width:1.75;
    filter:drop-shadow(0 0 4px color-mix(in srgb,var(--light-ray) calc(49% * var(--light-power)),transparent));
  }
  a[aria-current]::before {
    content:"";position:absolute;left:-6px;height:32px;border-radius:0 4px 4px 0;width:3px;
    background:linear-gradient(var(--light-scatter),var(--light-core) 46%,var(--light-ray));
    box-shadow:1px 0 9px var(--light-ray);
  }
  @supports (mask-composite: exclude) {
    a[aria-current]::after {
      content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;
      padding:1px;background:var(--light-rim);
      mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
      mask-composite:exclude;
    }
  }
  :global(:root[data-glow="off"]) a[aria-current] {background:var(--color-brand-primary-soft);}
  :global(:root[data-glow="off"]) a[aria-current]::before {background:var(--color-brand-primary);box-shadow:none;}
  :global(:root[data-glow="off"]) a[aria-current]::after {display:none;}
  :global(:root[data-glow="off"]) a[aria-current] path {stroke:var(--color-brand-primary);}
  @media (forced-colors:active) { a[aria-current] {outline:2px solid Highlight;} a[aria-current] path {stroke:currentColor;} }
  @media(max-width:800px){
    nav {flex-direction:row;gap:1px;padding:2px 3px;}
    a{flex:1;min-width:48px;height:50px;gap:3px;font-size:clamp(8px,2.4vw,10px);}
    a[aria-current]::before{left:20%;width:60%;top:-2px;height:2px;}
  }
</style>
