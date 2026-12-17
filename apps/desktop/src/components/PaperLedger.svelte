<script lang="ts">
  import { instruments, maxAge, readSnapshot, sources, stamp, utc, type Snapshot } from "$lib/markets";
  import { dollars, fillPrice, paperNames, quantityFor, type PaperAccount, type PaperPosition } from "$lib/paper";
  import AssetMark from "./AssetMark.svelte";
  import { paperReasons } from "$lib/paperAI";

  let { account, data, now, select }: {
    account: PaperAccount; data: Snapshot | null; now: number; select: (symbol: string) => void;
  } = $props();

  // The active watchlist can mark several positions from the same venue.
  // Never carry a mark across provider switches or an expired observation.
  const snapshot = $derived.by(() => {
    const source = data;
    if (!source || source.retrievedAt > now) return null;
    const asset = instruments.find(item => item.symbol === source.asset);
    return asset ? readSnapshot(source, asset, source.interval, now) : null;
  });
  const recent = $derived(account.history); // Newest first, in ledger order.
  const signed = (cents: number) => (cents > 0 ? "+" : "") + dollars(cents);
  const date = (ms: number) => ms > 0 && Number.isFinite(new Date(ms).valueOf()) ? stamp(ms) : "—";

  function mark(position: PaperPosition) {
    if (!snapshot) return null;
    const quote = snapshot.quotes.find(item => item.symbol === position.symbol);
    if (!quote) return null;
    const crypto = snapshot.provider === sources.crypto;
    const at = crypto ? snapshot.evidence[0].observedAt : quote.eventTime;
    if (at === undefined || at > now || now - at >= maxAge) return null;
    const micros = Math.round(quote.price * 1_000_000);
    if (!Number.isSafeInteger(micros) || micros <= 0 || !Number.isSafeInteger(position.quantity) ||
        position.quantity <= 0 || !Number.isSafeInteger(position.costCents)) return null;
    // Whole shares or 1e-8 crypto units. Keep the product exact until cents.
    const denominator = 10_000n * (crypto ? 100_000_000n : 1n);
    const value = (BigInt(position.quantity) * BigInt(micros) + denominator / 2n) / denominator;
    const pnl = Number(value - BigInt(position.costCents));
    if (!Number.isSafeInteger(pnl)) return null;
    return { micros, pnl, at, clock: crypto ? "Kraken observation" : "IEX trade" };
  }
</script>

<div class="ledger">
  <div class="columns">
    <section aria-label="Open paper positions">
      <header>
        <h2>Paper positions</h2>
        <span>{account.positions.length} open</span>
      </header>
      {#if account.positions.length}
        <div class="position labels" aria-hidden="true">
          <span>Instrument</span><span>Cost</span><span>Last</span><span>Indicative P&amp;L</span>
        </div>
        <div class="list">
          {#each account.positions as position (position.symbol)}
            {@const current = mark(position)}
            <button class="position" onclick={() => select(position.symbol)}
              aria-current={position.symbol === data?.asset ? "true" : undefined}
              title={"Open " + position.symbol + " in the paper desk"}>
              <span class="identity">
                <AssetMark symbol={position.symbol} size={25}/>
                  <span><b>{position.symbol}</b><small>{quantityFor(position.symbol, position.quantity)} units</small></span>
              </span>
              <span><span class="mobile">Cost</span>{dollars(position.costCents)}<small>At {fillPrice(position.priceMicros)}</small></span>
              {#if current}
                <span title={current.clock + " · " + stamp(current.at)}>
                  <span class="mobile">Last</span>{fillPrice(current.micros)}<small>{utc(current.at)} UTC</small>
                </span>
                <span class:up={current.pnl > 0} class:down={current.pnl < 0}>
                  <span class="mobile">Indicative P&amp;L</span>{signed(current.pnl)}
                </span>
              {:else}
                <span class="missing">No fresh quote</span>
              {/if}
            </button>
          {/each}
        </div>
        <p class="note">Indicative P&amp;L excludes exit costs. Select a position to view its market.</p>
      {:else}
        <div class="empty">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path d="m3 10 13-6 13 6-13 6zM3 16l13 6 13-6M3 22l13 6 13-6"/>
          </svg>
          <div><b>No open positions</b><p>Simulated purchases appear here until the position closes.</p></div>
        </div>
      {/if}
    </section>

    <section aria-label="Paper activity">
      <header>
        <h2>Latest activity</h2>
        <span>{recent.length < account.count ? recent.length + " of " : ""}{account.count} receipt{account.count === 1 ? "" : "s"}</span>
      </header>
      {#if recent.length}
        <div class="activity labels" aria-hidden="true">
          <span>Time · UTC</span><span>Paper order</span><span>Fill</span><span>Status</span>
        </div>
        <div class="list">
          {#each recent as receipt (receipt.id)}
            {@const filled = receipt.status === "filled"}
            <details>
              <summary class="activity">
                <time title={date(receipt.at)}>{date(receipt.at).slice(5, 16)}</time>
                <span class="order"><b>{receipt.symbol}</b><small>{receipt.side}</small></span>
                <span>{filled ? fillPrice(receipt.priceMicros) : "—"}</span>
                <span class="state" class:filled class:rejected={receipt.status === "rejected"}>{receipt.status}</span>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 3 5 5-5 5"/></svg>
              </summary>
              <div class="detail">
                {#if receipt.reason}<p>{receipt.reason}</p>{/if}
                <dl>
                  <dt>Recorded</dt><dd>{date(receipt.at)}</dd>
                  <dt>Rule</dt><dd>{paperNames[receipt.rule]} · {receipt.interval} min · {receipt.source === "openai" ? "OpenAI review" : "Local rules"}</dd>
                  {#if receipt.scan}
                    <dt>Scanner</dt><dd>{receipt.scan.votes}/3 votes · {receipt.scan.minVotes} required</dd>
                    <dt>Entry limits</dt><dd>{dollars(receipt.scan.budgetCents)} per entry · {receipt.scan.maxPositions} positions · {dollars(receipt.scan.maxCostCents)} total cost</dd>
                  {/if}
                  {#if receipt.news}
                    <dt>OpenAI news review</dt><dd>{receipt.news.model} · {receipt.news.rationale.replace("_"," ")} · {stamp(receipt.news.reviewedAt)}</dd>
                    {#each receipt.news.sources as src}<dt>{src.id}</dt><dd>{stamp(src.observedAt)} · {src.hash}</dd>{/each}
                    <dt>News evidence</dt><dd>{receipt.news.evidenceHash}</dd>
                    <dt>Scan prompt</dt><dd>{receipt.news.promptHash}</dd>
                    <dt>Scan response</dt><dd>{receipt.news.responseHash}</dd>
                  {/if}
                  {#if receipt.decision}
                    <dt>Model</dt><dd>{receipt.decision.model}</dd>
                    <dt>Reason</dt><dd>{paperReasons[receipt.decision.rationale]}</dd>
                    <dt>Prompt hash</dt><dd>{receipt.decision.promptHash}</dd>
                    <dt>Reply hash</dt><dd>{receipt.decision.responseHash}</dd>
                  {/if}
                  {#if receipt.status === "declined" && receipt.alternativeMicros !== undefined}
                    <dt>Declined preview</dt><dd>{fillPrice(receipt.alternativeMicros)} · No fill</dd>
                  {/if}
                  {#if filled}
                    <dt>Quantity</dt><dd>{quantityFor(receipt.symbol, receipt.quantity)} {receipt.symbol}</dd>
                    <dt>Gross fill</dt><dd>{dollars(receipt.amountCents)}</dd>
                    <dt>Fill fee</dt><dd>{dollars(receipt.feeCents)}</dd>
                    {#if receipt.side==="sell"}<dt>Net P&amp;L</dt><dd>{signed(receipt.realizedCents)}</dd>{/if}
                  {/if}
                  <dt>Bar end</dt><dd>{date(receipt.barEnd)}</dd>
                  <dt>Observed</dt><dd>{date(receipt.observedAt)}</dd>
                  <dt>Expiry</dt><dd>{date(receipt.expiresAt)}</dd>
                  <dt>Receipt ID</dt><dd>{receipt.id}</dd>
                  <dt>Evidence</dt><dd>{receipt.evidence || "—"}</dd>
                  <dt>Ticker hash</dt><dd>{receipt.tickerHash || "—"}</dd>
                  <dt>Bars hash</dt><dd>{receipt.barsHash || "—"}</dd>
                </dl>
              </div>
            </details>
          {/each}
        </div>
      {:else}
        <div class="empty">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path d="M6 4h20v24l-5-3-5 3-5-3-5 3zM11 10h10M11 15h10M11 20h5"/>
          </svg>
          <div><b>No activity yet</b><p>Expand a receipt here to check the outcome and source records.</p></div>
        </div>
      {/if}
    </section>
  </div>
</div>

<style>
  .ledger {
    --edge: 1px solid var(--color-border-default);
    --pad: clamp(12px, 1.2vw, 19px);
    color: var(--color-text-primary);
    font: 12px/1.4 var(--font-sans);
    container-type: inline-size;
  }
  .columns { display: grid; grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr); }
  section { min-width: 0; container-type: inline-size; }
  section + section { border-left: var(--edge); }
  header, .identity, .empty, .order { display: flex; align-items: center; gap: 9px; }
  header { justify-content: space-between; padding: 12px var(--pad); }
  h2 { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: -.015em; }
  p { margin: 0; color: var(--color-text-secondary); }
  b { font: 600 13px var(--font-sans); }
  header span, small, time, .missing { color: var(--color-text-tertiary); font: 400 11px/1.4 var(--font-mono); }
  small { display: block; }
  .position, .activity {
    display: grid;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 10px var(--pad);
    font: 500 12px/1.5 var(--font-mono);
    color: var(--color-text-primary);
    text-align: right;
    overflow-wrap: anywhere;
  }
  .position { grid-template-columns: 1.2fr 1fr 1fr 1.05fr; }
  .activity { grid-template-columns: 1.05fr 1fr 1fr .8fr 14px; }
  .position > :first-child, .activity > :nth-child(-n+2) { text-align: left; }
  .labels, .mobile {
    font: 500 10px var(--font-mono);
    text-transform: uppercase;
    letter-spacing: .045em;
    color: var(--color-text-tertiary);
  }
  .labels { background: var(--color-surface-solid); border-block: var(--edge); padding-block: 7px; }
  .mobile { display: none; }
  .list { max-height: clamp(205px, 30vh, 370px); overflow: auto; overscroll-behavior: contain; }
  button, summary { cursor: pointer; background: transparent; border: none; }
  button:focus-visible, summary:focus-visible { outline-offset: -2px; }
  button:hover, summary:hover { background: var(--color-surface-2); }
  button + button, details + details { border-top: var(--edge); }
  button[aria-current=true] { background: var(--color-brand-primary-soft); box-shadow: inset 2px 0 var(--color-brand-primary); }
  .identity :global(svg) { flex-shrink: 0; }
  .identity small { overflow-wrap: normal; }
  .missing { grid-column: 3 / -1; font-family: var(--font-sans); }
  .up { color: var(--color-up); }
  .down { color: var(--color-down); }
  .note { padding: 9px var(--pad); font-size: 11px; color: var(--color-text-tertiary); border-top: var(--edge); }
  .empty { padding: 18px var(--pad) 22px; border-top: var(--edge); gap: 14px; }
  .empty p { margin-top: 3px; }
  .empty svg, summary svg {
    fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round;
  }
  .empty svg { width: 30px; flex-shrink: 0; color: var(--color-chart-secondary); }
  section + section .empty svg { color: var(--color-brand-primary); }
  summary { list-style: none; }
  summary::-webkit-details-marker { display: none; }
  .order { gap: 6px; flex-wrap: wrap; }
  .order small { text-transform: uppercase; }
  .state { font: 500 12px var(--font-sans); text-transform: capitalize; color: var(--color-text-secondary); }
  .state.filled { color: var(--color-chart-secondary); }
  .state.rejected { color: var(--color-warning); }
  summary svg { width: 14px; color: var(--color-text-tertiary); }
  details[open] summary { background: var(--color-brand-primary-soft); }
  details[open] summary svg { transform: rotate(90deg); }
  .detail { padding: 12px var(--pad); background: var(--color-surface-solid); }
  .detail p { margin-bottom: 9px; overflow-wrap: anywhere; }
  dl { display: grid; grid-template-columns: 83px minmax(0, 1fr); margin: 0; gap: 5px 9px; }
  dt { color: var(--color-text-tertiary); }
  dd { margin: 0; overflow-wrap: anywhere; font: 400 11px/1.5 var(--font-mono); user-select: text; }
  @container (max-width: 900px) {
    .columns { grid-template-columns: minmax(0, 1fr); }
    section + section { border-left: none; border-top: var(--edge); }
  }
  @container (max-width: 445px) {
    .position.labels { display: none; }
    button.position { grid-template-columns: 1fr 1fr; gap: 10px; }
    button.position:nth-child(1) { border-top: var(--edge); }
    .mobile { display: block; margin-bottom: 1px; }
    .position > :nth-child(3) { text-align: left; }
    .missing { grid-column: 1 / -1; }
    .activity { grid-template-columns: 70px 1fr minmax(80px, 1.1fr) .9fr 13px; gap: 5px; }
    .activity time { max-width: 5ch; }
    .order { flex-direction: column; align-items: flex-start; gap: 1px; }
  }
  @container (max-width: 335px) {
    .activity { grid-template-columns: 52px 1fr 1.2fr 71px 13px; }
    .activity > :nth-child(3) { font-size: 11px; }
  }
</style>
