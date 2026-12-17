<script lang="ts">
  import MarketSplash from "$lib/MarketSplash.svelte";
  import ThemePicker from "$lib/ThemePicker.svelte";
  import "../app.css";

  let { children } = $props();
  let starting = $state(true);
</script>

{#if starting}
  <MarketSplash onfinish={() => (starting = false)} />
{/if}
<div style="display: contents" inert={starting}>
  {@render children()}
  <ThemePicker />
</div>
