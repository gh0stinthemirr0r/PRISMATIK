<script lang="ts">
  import { getContext, onMount, type Snippet } from "svelte";
  import PrismMark from "./PrismMark.svelte";
  import PrismLight from "./PrismLight.svelte";
  import WorkspaceClock from "./WorkspaceClock.svelte";
  let {
    title = "PRISMATIK", onOpenPalette, children, sidebar, status,
  }: {
    title?: string;
    onOpenPalette?: () => void;
    children?: Snippet;
    sidebar?: Snippet;
    status?: Snippet;
  } = $props();

  const sharedPalette = getContext<(() => void) | undefined>("prismatik:open-palette");
  let rail = $state<HTMLElement>();
  let modifier = $state("Ctrl");
  onMount(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) modifier = "⌘";
    const active = rail?.querySelector<HTMLElement>('[aria-current="page"]');
    if (active && rail && rail.scrollWidth > rail.clientWidth) rail.scrollLeft = active.offsetLeft - 12;
  });
</script>

<div class="shell">
  <header class="top">
    <PrismLight />
    <a class="brand" href="/workspace" aria-label={title + " workspace"}>
      <PrismMark />
      <span>{title}</span>
    </a>
    {#if status}<div class="extra">{@render status()}</div>{/if}
    {#if onOpenPalette || sharedPalette}
      <button class="finder" type="button" onclick={onOpenPalette ?? sharedPalette}
        title={"Open command palette (" + modifier + " K)"}
        aria-label="Search &amp; Commands" aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog">
        <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
        </svg>
        <span class="detail">Search &amp; Commands</span>
        <span class="short">Search</span>
        <kbd>{modifier} K</kbd>
      </button>
    {/if}
    <div class="context">
      <WorkspaceClock />
    </div>
  </header>
  <div class="body" class:hasRail={!!sidebar}>
    {#if sidebar}
      <aside class="rail" bind:this={rail}>
        <PrismLight rail />
        {@render sidebar()}
      </aside>
    {/if}
    <main class="stage">{@render children?.()}</main>
    <div class="frame" aria-hidden="true"></div>
  </div>
</div>

<style>
  .shell {
    --rail-width:68px;
    color:var(--color-text-primary);
    font:var(--font-size-base) var(--font-sans);
    font-variant-numeric:tabular-nums;
    background:var(--color-surface-0);
    min-height:100dvh;
  }
  .top,.brand,.context,.finder { display:flex;align-items:center; }
  .top { position:sticky;top:0;z-index:30;height:54px;padding:0 54px 0 17px;gap:clamp(14px,2.1vw,44px);
    background:var(--color-surface-solid);border-bottom:1px solid var(--color-border-default); }
  .brand { flex:none;gap:9px;text-decoration:none; font-weight:700;letter-spacing:.13em;font-size:14px; }
  .brand span { color: color-mix(in srgb,var(--light-ray) 12%,var(--color-text-primary)); }
  .extra { min-width:0; overflow-x:auto; scrollbar-width:none; }
  .top .extra :global(a[aria-current="page"]) {
    color: var(--color-text-primary);
    background:
      radial-gradient(ellipse 80% 50% at 50% 105%,color-mix(in srgb,var(--light-ray) 19%,transparent),transparent),
      color-mix(in srgb,var(--color-brand-primary) 11%,var(--color-surface-solid));
    box-shadow: inset 0 -1px 0 color-mix(in srgb,var(--light-ray) 75%,transparent);
  }
  .top .extra :global(a[aria-current="page"] svg) { color: var(--color-chart-secondary); }
  .finder { position:absolute;left:50vw;translate:-50% 0;top:10px;width:var(--workspace-search-rest,252px);height:34px;
    padding:0 7px 0 11px;gap:9px; border:1px solid transparent; border-radius:6px;
    color:var(--color-text-secondary); font-size:12px;cursor:pointer;
    background: linear-gradient(var(--color-surface-0),var(--color-surface-0)) padding-box, var(--light-rim) border-box;
    box-shadow: 0 2px 14px -3px color-mix(in srgb,var(--light-split) calc(19% * var(--light-power)),transparent);
  }
  .finder svg { color:var(--color-chart-secondary);stroke:currentColor;stroke-width:1.7;fill:none;flex:none; }
  .finder span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .finder .short {display:none;}
  .finder:hover,.finder:focus-visible {color:var(--color-text-primary);border-color:var(--color-brand-primary);}
  .context { margin-left:auto;gap:18px;flex:none; }
  kbd { margin-left:auto;padding:2px 5px;border:1px solid var(--color-border-default);border-radius:4px;white-space:nowrap;font:10px var(--font-mono);background:var(--color-surface-2); }
  .body { display:grid;grid-template-columns:minmax(0,1fr); }
  .hasRail {grid-template-columns:var(--rail-width) minmax(0,1fr);}
  .rail { position:sticky;top:54px;height:calc(100dvh - 54px);z-index:20;overflow:auto;scrollbar-width:none;border-right:1px solid var(--color-border-default);background:var(--color-surface-solid); }
  .stage { min-width:0; }
  /* The hairlines occupy the viewport edge only. Surface backgrounds and
     the central chart remain opaque and keep their original contrast. */
  .frame {
    position: fixed;
    inset: 54px 0 0 0;
    pointer-events: none;
    z-index: 18;
  }
  .frame::before, .frame::after {
    content: "";
    position: absolute;
    right: 0;
    bottom: 0;
    opacity: calc(.7 * var(--light-power));
  }
  .frame::before {
    width: 12px;
    height: 100%;
    background:
      radial-gradient(ellipse 12px 38% at 100% 26%,color-mix(in srgb,var(--light-ray) 25%,transparent),transparent),
      linear-gradient(180deg,var(--light-split),var(--light-ray) 26%,transparent 45% 63%,var(--light-scatter)) right / 1px 100% no-repeat;
  }
  .frame::after {
    width: 100%;
    height: 9px;
    background:
      radial-gradient(ellipse 22% 9px at 79% 100%,color-mix(in srgb,var(--light-scatter) 28%,transparent),transparent),
      linear-gradient(90deg,var(--light-ray),transparent 27% 43%,var(--light-split),var(--light-scatter) 82%,var(--light-split)) bottom / 100% 1px no-repeat;
  }
  .hasRail .frame { left: var(--rail-width); }
  :global(:root[data-glow="off"]) .finder { background: var(--color-surface-0); border: 1px solid var(--color-border-default); }
  :global(:root[data-glow="off"]) .extra :global(a[aria-current="page"]) { background:var(--color-brand-primary-soft); box-shadow:none; }
  @media (forced-colors:active){ .frame{display:none;} }
  @media(max-width:1140px){.top{gap:14px;}.top:has(.extra) .brand span{display:none;}}
  @media(max-width:830px){.finder .detail{display:none;}.finder .short{display:inline;}}
  @media(max-width:800px){
    .frame { display:none; }
    .top{gap:10px;}
    .hasRail{grid-template-columns:minmax(0,1fr);}
    .rail {position:fixed;top:auto;bottom:0;left:0;right:0;height:auto;border:0;border-top:1px solid var(--color-border-default);padding-bottom:env(safe-area-inset-bottom); }
    .stage{padding-bottom:calc(56px + env(safe-area-inset-bottom));}
  }
  @media(max-width:740px){
    .top{padding-left:10px;gap:8px;}
    .brand{font-size:12px;gap:5px;}
  }
  @media(max-width:670px){kbd{display:none;}}
  @media(max-width:500px){
    .finder .short{display:none;}
    .finder{justify-content:center;padding:0;}
  }
  @media(max-width:395px){ .top{padding-left:7px;gap:6px;} }
  @media(max-width:355px){ .top{gap:4px;} }
</style>
