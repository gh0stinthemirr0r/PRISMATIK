<script lang="ts">
  // A folded ribbon for the connection panel. Pure geometry without a price scale.
  const id = $props.id();
</script>

<svg aria-hidden="true" viewBox="0 0 500 320" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id={id+"mesh"} x2=".95" y2=".3">
      <stop stop-color="#579dfa" stop-opacity=".08"/>
      <stop offset=".47" stop-color="var(--color-brand-primary)"/>
      <stop offset=".75" stop-color="var(--color-chart-secondary)"/>
      <stop offset="1" stop-color="#ba73ff" stop-opacity=".28"/>
    </linearGradient>
    <radialGradient id={id+"halo"}>
      <stop stop-color="var(--color-chart-accent)" stop-opacity=".22"/>
      <stop offset="1" stop-color="var(--color-chart-secondary)" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <ellipse cx="302" cy="154" rx="224" ry="155" fill={"url(#"+id+"halo)"}/>
  <g stroke={"url(#"+id+"mesh)"} fill="none" stroke-width=".9">
    {#each Array(50) as _,i}
      <path opacity={.45+.5*i/50} d={"M-5 "+(270-i*2)+" C150 "+(280+i*2)+" 232 "+(10+i*5)+" 324 "+(45+i*2)+" S435 "+(310-i*6)+" 520 "+(125+i*2)} />
    {/each}
  </g>
</svg>
<style>
  svg { position:absolute; z-index:0; width:65%; right:0; top:0; height:100%; pointer-events:none; mask-image:linear-gradient(90deg,transparent,#000 40%); }
  @media(max-width:700px){svg{ opacity:.45; width:90%; }}
</style>
