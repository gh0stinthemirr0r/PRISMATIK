<script lang="ts">
  import type { Client, Table } from "@finos/perspective";
  import type { PerspectiveRow } from "./bootstrap";

  let {
    rows = [],
    height = 320,
    plugin = "Datagrid",
    title = "Perspective",
  }: {
    rows?: PerspectiveRow[];
    height?: number;
    plugin?: string;
    title?: string;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let status = $state<"loading" | "ready" | "fallback">("loading");
  let pending = Promise.resolve();

  $effect(() => {
    const container = host;
    const data = $state.snapshot(rows);
    const config = { plugin, settings: false, title };
    if (!container || !data.length) return;

    // Each render owns its handles. Drain in-flight work before deletion or reuse.
    let disposed = false;
    let viewer: HTMLPerspectiveViewerElement | undefined;
    let client: Client | undefined;
    let table: Table | undefined;
    status = "loading";

    async function release() {
      try { await viewer?.delete(); } catch { /* May already be detached. */ }
      try { await table?.delete({ lazy: true }); } catch { /* Worker may have failed. */ }
      try { await client?.terminate(); } catch { /* Already terminated. */ }
      viewer?.remove();
      viewer = table = client = undefined;
    }

    pending = pending.then(async () => {
      if (disposed) return;
      try {
        const { ensurePerspective } = await import("./bootstrap");
        if (disposed) return;
        const perspective = await ensurePerspective();
        if (disposed) return;
        client = await perspective.worker();
        if (disposed) return;
        table = await client.table(data);
        if (disposed) return;
        viewer = document.createElement("perspective-viewer");
        viewer.setAttribute("theme", "Pro Dark");
        container.replaceChildren(viewer);
        await viewer.load(table);
        if (disposed) return;
        await viewer.restore(config);
        if (!disposed) status = "ready";
      } catch {
        if (!disposed) status = "fallback";
        await release();
      }
    });

    return () => {
      disposed = true;
      // Keep a pending load attached until it settles. The host is hidden while loading.
      pending = pending.then(release);
    };
  });
</script>

<div class="psp" style:height={rows.length ? `${height}px` : "auto"}>
  <div class="psp__host" class:visible={status === "ready" && rows.length > 0}
    bind:this={host} role="region" aria-label={title} inert={status !== "ready"}></div>
  {#if rows.length === 0}
    <p role="status">No rows to display for {title}.</p>
  {:else if status === "loading"}
    <p role="status">Loading {title}…</p>
  {:else if status === "fallback"}
    {@const columns = Object.keys(rows[0])}
    <p role="status">Interactive grid unavailable. Showing the same data in a table.</p>
    <table aria-label={title}>
      <thead><tr>{#each columns as column}<th scope="col">{column}</th>{/each}</tr></thead>
      <tbody>
        {#each rows as row}
          <tr>{#each columns as column}<td>{row[column] ?? "—"}</td>{/each}</tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>

<style>
  .psp {
    position: relative;
    overflow: auto;
    border: 1px solid var(--color-border-default);
    border-radius: var(--radius-md);
    background: var(--color-surface-1);
    font-size: var(--font-size-sm);
  }
  .psp__host {
    position: absolute;
    inset: 0;
    visibility: hidden;
  }
  .psp__host.visible { visibility: visible; }
  .psp__host :global(perspective-viewer) {
    display: block;
    width: 100%;
    height: 100%;
  }
  p { margin: 0; padding: var(--space-4); color: var(--color-text-secondary); }
  table { width: 100%; border-collapse: collapse; font-family: var(--font-mono); }
  th, td { padding: var(--space-2); border-bottom: 1px solid var(--color-border-default); text-align: left; white-space: nowrap; }
  th { position: sticky; top: 0; background: var(--color-surface-solid); }
</style>
