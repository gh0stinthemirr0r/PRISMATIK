<script lang="ts">
  let { labels, step, done = false }: { labels: string[]; step: number; done?: boolean } = $props();
</script>

<ol aria-label="Setup progress">
  {#each labels as label, index}
    {@const complete = done || index < step}
    <li class:complete aria-current={index === step && !done ? "step" : undefined}>
      <span>
        {#if complete}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="m2 8 4 4 8-8" />
          </svg>
        {:else}
          0{index + 1}
        {/if}
      </span>
      {label}
    </li>
  {/each}
</ol>

<style>
  ol { display: flex; gap: 6px; margin: 0; padding: 0; list-style: none; }
  li {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 7px;
    padding-block: 0 10px;
    border-bottom: 2px solid var(--color-border-default);
    color: var(--color-text-tertiary);
    font-size: 12px;
    font-weight: 500;
    transition: border-color var(--duration-base);
  }
  span {
    display: grid;
    place-items: center;
    width: 18px;
    font: 500 11px var(--font-mono);
  }
  [aria-current] { border-color: var(--color-brand-primary); color: var(--color-brand-primary); }
  .complete { color: var(--color-up); border-color: var(--color-up); }
  @media (max-width: 480px) {
    li { flex-direction: column; justify-content: start; gap: 4px; text-align: center; font-size: 11px; }
    span { height: 15px; }
  }
</style>
