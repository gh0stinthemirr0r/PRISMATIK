<script lang="ts">
  let { splash = false }: { splash?: boolean } = $props();
  // The shell and splash coexist during startup. SVG paint servers must stay
  // unique even while one instance sits behind the other.
  const id = $props.id();
</script>

<span class="prism" class:splash aria-hidden="true">
  <svg class="facets" viewBox="0 0 104 104">
    <defs>
      <linearGradient id={id + "-a"} x1="0" y1="1" x2=".75" y2="0">
        <stop stop-color="var(--facet-in,#159eea)"/><stop offset=".65" stop-color="var(--facet-ray,#6af6f9)"/><stop offset="1" stop-color="var(--facet-core,#edffff)"/>
      </linearGradient>
      <linearGradient id={id + "-b"} x1=".1" y1="0" x2=".7" y2="1">
        <stop stop-color="var(--facet-core,#e5e4ff)"/><stop offset=".52" stop-color="var(--facet-scatter,#af92ff)"/><stop offset="1" stop-color="var(--facet-split,#7351ef)"/>
      </linearGradient>
      <linearGradient id={id + "-c"} x1=".18" y1=".35" x2="1" y2=".65">
        <stop stop-color="var(--facet-ray,#72baff)"/><stop offset="1" stop-color="var(--facet-split,#4f51de)"/>
      </linearGradient>
    </defs>
    <g class="left">
      <path fill={"url(#" + id + "-a)"} d="M4 88 48 10h15L19 88Z"/>
      <path fill="#d2feff" opacity=".55" d="M4 88 48 10h5Z"/>
    </g>
    <g class="right">
      <path fill={"url(#" + id + "-b)"} d="m65 16 36 67-17 4-28-54Z"/>
      <path fill="#f3f0ff" opacity=".33" d="m65 16 36 67-8-5Z"/>
    </g>
    <g class="base">
      <path fill={"url(#" + id + "-c)"} d="m25 88 20-35 10 18h14l10 17Z"/>
      <path fill="#b8daff" opacity=".42" d="m25 88 20-35 10 18Z"/>
    </g>
  </svg>
  <span class="beam"></span>
  <svg class="spectrum" viewBox="0 -100 320 200" preserveAspectRatio="none">
    <path fill="var(--facet-scatter,#b460ff)" d="M0 0 320-99v36Z"/>
    <path fill="var(--facet-split,#666cff)" d="M0 0 320-61v30Z"/>
    <path fill="var(--facet-in,#2999ff)" d="M0 0 320-30V-5Z"/>
    <path fill="var(--facet-ray,#49faff)" d="M0 0 320-5V17Z"/>
    <path fill="var(--facet-core,#46ffb6)" d="M0 0 320 18v21Z"/>
    <path fill="var(--facet-out,#ffe176)" d="M0 0 320 40v19Z"/>
    <path fill="var(--facet-scatter,#ff8767)" d="M0 0 320 60v16Z"/>
    <path fill="var(--facet-split,#ff538c)" d="M0 0 320 78v21Z"/>
    <path fill="none" stroke="#fff" stroke-opacity=".65" stroke-width=".8"
      d="M320-96 0 0 320-30M320 4 0 0 320 58"/>
  </svg>
  <span class="flare"></span>
</span>

<style>
  .prism {
    --side: 30px;
    --spread: 66%;
    --height: 112%;
    --incoming: 115%;
    --shine: 56%;
    --line: 1px;
    --halo: 5px;
    display: block;
    position: relative;
    flex: none;
    width: var(--side);
    height: var(--side);
    pointer-events: none;
    isolation: isolate;
  }
  .prism.splash {
    --side: clamp(72px,12vmin,116px);
    --spread: min(62vw, 106vmin);
    --height: clamp(116px, 31vw, 52vh);
    --incoming: 58vw;
    --shine: 86%;
    --line: 2px;
    --halo: 19px;
  }
  /* The splash has its own fixed backdrop. The toolbar mark draws light
     from the surrounding theme including its inverted light-mode values. */
  .prism:not(.splash) {
    --facet-ray: var(--light-ray);
    --facet-split: var(--light-split);
    --facet-scatter: var(--light-scatter);
    --facet-core: var(--light-core);
    --facet-in: color-mix(in srgb,var(--light-ray),var(--light-split));
    --facet-out: color-mix(in srgb,var(--light-ray),var(--light-scatter));
  }
  .facets {
    width: 100%;
    height: 100%;
    display: block;
    filter: drop-shadow(0 0 var(--halo) #5eacff85);
  }
  .prism:not(.splash) .facets {
    filter: drop-shadow(0 0 var(--halo) color-mix(in srgb,var(--facet-ray) calc(45% * var(--light-power)),transparent));
  }
  .splash g { animation: assemble 530ms cubic-bezier(.17,.83,.25,1) both; }
  .left { --entry: translate(-9px,6px); }
  .right { --entry: translate(9px,6px); }
  .base { --entry: translate(0,12px); }
  /* A common origin on the right facet keeps all three layers registered
     independently of the mark size and the viewport aspect ratio. */
  .beam,.spectrum,.flare { position: absolute; top: 43%; left: 64%; }
  .splash::before {
    content: "";
    position: absolute;
    z-index: -1;
    top: 43%;
    left: 64%;
    width: 140vmax;
    height: 140vmax;
    translate: -50% -50%;
    background: conic-gradient(transparent 58deg, #a691ff42 77deg, #9366ff1a 79deg,
      #38baff66 88deg, #67e6ff44 91deg, #ffa48730 104deg, transparent 118deg 258deg,
      #5591ff15 266deg, #81f4ff50 270deg, #66a6ff18 274deg, transparent 285deg);
    mask-image: radial-gradient(circle, #000 2%, transparent 46%);
    animation: flash var(--duration,1050ms) ease-out both;
  }
  .beam {
    width: var(--incoming);
    height: var(--line);
    translate: -100% -50%;
    transform-origin: right center;
    background: linear-gradient(90deg, transparent, #55d9ffad 32%, #c8ffff 69%, white);
    box-shadow: 0 0 var(--halo) #48d5ff, 0 0 calc(2 * var(--halo)) #3276ff99;
  }
  .prism:not(.splash) .beam {
    background: linear-gradient(90deg,transparent,var(--facet-ray) 45%,var(--facet-core));
    box-shadow: 0 0 var(--halo) var(--facet-ray), 0 0 calc(2 * var(--halo)) var(--facet-in);
  }
  .spectrum {
    width: var(--spread);
    height: var(--height);
    translate: 0 -50%;
    transform-origin: left center;
    mask-image: linear-gradient(90deg, #000, #000e 32%, #0007 67%, transparent);
    animation: pulse 7s ease-in-out infinite;
  }
  .flare {
    width: var(--shine);
    height: var(--shine);
    translate: -50% -50%;
    background: radial-gradient(circle, white 5%, #ebfbff 10%, #97eaff91 22%, #ba93ff33 46%, transparent 70%);
    animation: pulse 7s ease-in-out infinite;
  }
  .flare::before,.flare::after {
    content: "";
    position: absolute;
    inset: 0;
    background: white;
    clip-path: polygon(50% 0,53% 45%,100% 50%,53% 55%,50% 100%,47% 55%,0 50%,47% 45%);
  }
  .flare::after { transform: rotate(45deg) scale(.48); opacity: .7; }
  .prism:not(.splash) .flare {
    background: radial-gradient(circle, white 6%, var(--facet-ray) 13%,
      color-mix(in srgb,var(--facet-split) 40%,transparent) 30%, transparent 70%);
  }
  .splash .beam { animation: enter 370ms ease-out both; }
  .splash .spectrum { animation: disperse var(--duration,1050ms) cubic-bezier(.2,.76,.25,1) both; }
  .splash .flare { animation: flash var(--duration,1050ms) ease-out both; }
  @keyframes assemble { from { opacity:.2; transform:var(--entry); } }
  @keyframes enter { from { transform: scaleX(.15); opacity: 0; } }
  @keyframes disperse {
    0%,18% { opacity: 0; transform: scale(.1,.02); }
    52% { opacity: .92; transform: scale(1,.84); }
    100% { opacity: .62; transform: scale(1,1); }
  }
  @keyframes flash {
    0%,15% { opacity: 0; transform: scale(.16); }
    44% { opacity: 1; transform: scale(1.16); }
    100% { opacity: .86; transform: scale(.76); }
  }
  @keyframes pulse {
    0%,100% { opacity: .87; transform: scale(.93); }
    46% { opacity: 1; transform: scale(1); }
  }
  @media (max-width: 740px) {
    .prism:not(.splash) { --spread: 55%; --incoming: 94%; }
  }
  @media (max-width: 355px) { .prism:not(.splash) { --side: 24px; } }
  :global(:root[data-glow="off"]) .prism .facets { filter: none; }
  :global(:root[data-glow="off"]) .prism .beam { box-shadow: none; }
  :global(:root[data-glow="off"]) .prism:not(.splash) :is(.flare,.spectrum,.beam) { display: none; }
  :global(:root[data-motion="reduce"]) .prism * { animation: none; }
  @media (prefers-reduced-motion: reduce) { .prism *, .splash::before { animation: none; } }
</style>
