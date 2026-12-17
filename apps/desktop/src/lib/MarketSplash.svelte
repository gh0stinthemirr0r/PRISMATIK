<script lang="ts">
  import { onMount } from "svelte";
  import { PrismMark } from "@prismatik/ui";
  import { readStudio, studioKey } from "./styleStudio";

  let { onfinish }: { onfinish: () => void } = $props();
  const duration = 1050;

  onMount(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduced = motion.matches;
    try { reduced ||= readStudio(localStorage.getItem(studioKey)).motion === "reduce"; }
    catch { /* The operating-system preference still applies. */ }
    if (reduced) {
      onfinish();
      return;
    }
    const timer = window.setTimeout(onfinish, duration);
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") onfinish();
      event.stopPropagation();
    };
    window.addEventListener("keydown", dismiss, true);
    motion.addEventListener("change", onfinish);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", dismiss, true);
      motion.removeEventListener("change", onfinish);
    };
  });
</script>

<div class="splash" role="status" style:--duration={duration+"ms"}>
  <div class="identity">
    <PrismMark splash />
    <span>PRISMATIK</span>
  </div>
</div>

<style>
  :global(html:has(.splash)) { overflow: hidden; }
  .splash {
    position:fixed; inset:0; z-index:1000; display:grid; place-items:center;
    overflow:hidden; background:radial-gradient(ellipse at 50% 44%,#111934 0%,#080d1a 43%,#050810 84%);
    user-select:none; touch-action:none; animation:dismiss var(--duration) both;
  }
  .identity { position:relative; display:grid; justify-items:center; gap:18px; }
  span {
    font:600 clamp(1.4rem,3.6vmin,2.8rem)/1 var(--font-sans);
    color:#f2f7ff; letter-spacing:.25em; padding-left:.25em;
    animation:reveal 480ms ease-out both;
  }
  @keyframes dismiss { 0%,72%{opacity:1} 100%{opacity:0} }
  @keyframes reveal { from { opacity:.25; letter-spacing:.18em; } }
  @media (prefers-reduced-motion: reduce) { .splash { display:none; } }
</style>
