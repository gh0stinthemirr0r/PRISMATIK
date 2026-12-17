<script lang="ts">
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";

  onMount(() => {
    let returning = false;
    try { returning = localStorage.getItem("first_run_complete") === "true"; } catch { /* first run */ }
    void goto(returning ? "/workspace" : "/onboarding", { replaceState: true });
  });
</script>

<svelte:head>
  <title>PRISMATIK</title>
  <meta name="description" content="Local-first research for US stocks and crypto with traceable market observations." />
</svelte:head>

<main><a href="/onboarding">Open PRISMATIK</a></main>

<style>
  main { min-height: 100dvh; display: grid; place-items: center; }
  a { color: var(--color-brand-primary); }
</style>
