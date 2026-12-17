<script lang="ts">
  // One optical strip, rotated down the desktop rail. It never shares a
  // coordinate system with a chart or receives a market observation.
  let { rail = false }: { rail?: boolean } = $props();
  const id = $props.id();
  const paint = (name: string) => "url(#" + id + "-" + name + ")";
</script>

<div class="light" class:rail aria-hidden="true">
  <div class="strip">
    <svg viewBox="0 0 1440 54" preserveAspectRatio="none">
      <defs>
        <linearGradient id={id + "-glass"} gradientUnits="userSpaceOnUse" x1="0" x2="1440">
          <stop stop-color="var(--light-ray)"/>
          <stop offset=".17" stop-color="var(--light-split)"/>
          <stop offset=".34" stop-color="var(--light-scatter)"/>
          <stop offset=".46" stop-color="var(--light-split)"/>
          <stop offset=".63" stop-color="var(--light-ray)"/>
          <stop offset=".77" stop-color="var(--light-split)"/>
          <stop offset=".91" stop-color="var(--light-scatter)"/>
          <stop offset="1" stop-color="var(--light-ray)"/>
        </linearGradient>
        <linearGradient id={id + "-split"} gradientUnits="userSpaceOnUse" x1="752" y1="52" x2="1280" y2="0">
          <stop stop-color="var(--light-split)" stop-opacity="0"/>
          <stop offset=".4" stop-color="var(--light-ray)"/>
          <stop offset=".47" stop-color="var(--light-core)"/>
          <stop offset=".63" stop-color="var(--light-split)"/>
          <stop offset="1" stop-color="var(--light-scatter)" stop-opacity="0"/>
        </linearGradient>
        <radialGradient id={id + "-glint"}>
          <stop stop-color="var(--light-core)"/>
          <stop offset=".12" stop-color="var(--light-ray)" stop-opacity=".76"/>
          <stop offset=".46" stop-color="var(--light-split)" stop-opacity=".35"/>
          <stop offset="1" stop-color="var(--light-split)" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <g class="facet" fill={paint("glass")}>
        <path opacity=".12" d="M-12 21 366 53 578-10 522 17 346 62Z"/>
        <path opacity=".22" d="M165 57 392 45 529 12 388 51Z"/>
        <path opacity=".2" d="M387 50 605-14 641-14Z"/>
        <path opacity=".15" d="M-12 17 65 3 245-6 95 6Z"/>
        <path opacity=".09" d="M722 62 1000 17 1434-13 1050 31Z"/>
        <path opacity=".26" d="M748 62 1000 17 1129-12 1002 20Z"/>
        <path opacity=".14" d="M1000 17 1408-13 1168-10Z"/>
        <path opacity=".11" d="M969 14 1268 57 1420 57Z"/>
        <path opacity=".18" d="M985 15 1378 56 1190 43Z"/>
      </g>
      <g fill="none" stroke={paint("glass")} stroke-width=".85">
        <path opacity=".64" d="M-36 18 366 53 595-11M-4 16 102 3 230-5M968 14 1391 58"/>
        <path opacity=".32" d="M0 25 430 52 603-4M65 52 395 44 559 5 742-9M780 54 1020 24 1251-12"/>
        <path opacity=".44" d="M182 57 406 47 579-5M853 53 1003 19 1186-3M978 14 1275 55"/>
      </g>
      <path stroke={paint("split")} stroke-width="1.1" fill="none" d="M725 61 1000 17 1291-5"/>
      <ellipse cx="1000" cy="17" rx="121" ry="21" fill={paint("glint")} opacity=".64"/>
      <ellipse cx="389" cy="46" rx="94" ry="11" fill={paint("glint")} opacity=".54"/>
      <g fill="var(--light-core)">
        <path opacity=".87" d="M944 17 998 16.2 1000 9 1002 16.2 1056 17 1002 17.8 1000 25 998 17.8Z"/>
        <path opacity=".73" d="M351 46 388 45.4 389 40 390 45.4 421 46 390 46.6 389 52 388 46.6Z"/>
      </g>
    </svg>
  </div>
</div>

<style>
  .light {
    position: absolute;
    inset: 0;
    overflow: hidden;
    contain: paint;
    pointer-events: none;
    z-index: -1;
    /* A still character is retained when only motion is disabled. */
    opacity: calc(.76 * var(--light-power));
    mask-image: linear-gradient(180deg, #000 2%, #0005 33%, #0004 64%, #000 97%);
  }
  .strip {
    position: absolute;
    width: 100%;
    height: 100%;
    background:
      radial-gradient(ellipse 16% 145% at 68% -20%, color-mix(in srgb,var(--light-ray) 32%,transparent), transparent),
      radial-gradient(ellipse 17% 126% at 31% 115%, color-mix(in srgb,var(--light-scatter) 31%,transparent), transparent),
      radial-gradient(ellipse 16% 75% at 3% 3%, color-mix(in srgb,var(--light-split) 30%,transparent), transparent);
  }
  svg {
    position: absolute;
    inset: 0 -2%;
    width: 104%;
    height: 100%;
    transform: skewX(var(--light-bend));
    animation: refract 18s ease-in-out infinite alternate;
  }
  .facet { transform: skewX(calc(-.7 * var(--light-bend))); transform-origin: center; }
  .strip::before, .strip::after {
    content: "";
    position: absolute;
    bottom: 0;
    left: 0;
    height: 1px;
    width: 100%;
    background: var(--light-spectrum);
    opacity: .6;
  }
  .strip::after {
    height: 8px;
    width: 26%;
    left: 18%;
    opacity: 1;
    background:
      radial-gradient(ellipse 44% 100% at 50% 110%, color-mix(in srgb,var(--light-ray) 65%,transparent),transparent),
      linear-gradient(90deg,transparent,var(--light-core),transparent) bottom / 100% 1px no-repeat;
    animation: travel 16s ease-in-out infinite alternate;
  }
  @keyframes travel { to { transform: translateX(185%); } }
  @keyframes refract {
    from { transform: translateX(-1.1%) skewX(var(--light-bend)); }
    to { transform: translateX(1.2%) skewX(calc(-.45 * var(--light-bend))); }
  }
  .rail {
    opacity: calc(.63 * var(--light-power));
    mask-image: linear-gradient(90deg,#000, #0005 13%, #0001 30% 70%, #0006 88%, #000);
  }
  .rail .strip {
    transform-origin: top left;
    transform: rotate(-90deg) translateX(-100%);
    width: calc(100dvh - 54px);
    height: var(--rail-width);
  }
  .rail svg { animation: none; }
  .rail .strip::after { animation-duration: 13s; animation-delay: -5s; }
  @media (min-width: 1080px) {
    /* Leave the brighter parts of the dispersion in the gaps between controls. */
    .light:not(.rail) {
      mask-image:
        linear-gradient(180deg,#000 2%,#0004 27% 72%,#000 97%),
        radial-gradient(ellipse 16% 160% at 70% 20%,#000,transparent);
    }
  }
  @media (max-width: 800px) {
    .rail { mask-image: linear-gradient(180deg,#000,#0002 24% 78%,#000); }
    .rail .strip { transform: scaleY(-1); width: 100%; height: 100%; }
    .light:not(.rail) { mask-image: linear-gradient(180deg,#000,#0002 23% 78%,#000); }
    svg { animation: none; }
  }
  :global(:root[data-motion="reduce"]) svg, :global(:root[data-motion="reduce"]) .strip::after { animation: none; }
  :global(:root[data-glow="off"]) .light { display: none; }
  @media (prefers-reduced-motion: reduce) { svg, .strip::after { animation: none; } }
  @media (forced-colors: active) { .light { display: none; } }
</style>
