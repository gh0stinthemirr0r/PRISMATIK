<script lang="ts">
  import { terminalFetch } from "$lib/terminalFetch";
  import { onDestroy, tick } from "svelte";
  import { issues, requestSnapshot, type Issue } from "$lib/feed";
  import { stamp, type Asset } from "$lib/markets";
  import SetupProgress from "./SetupProgress.svelte";

  let { asset, interval, finish, cancel }: {
    asset: Asset; interval: number; finish: () => void; cancel: () => void;
  } = $props();

  const steps = ["Paper keys", "Connector", "Verify feed"];
  const launch = "python -I scripts/connect_alpaca.py";
  const build = "cargo build --locked -p prismatik-application --bin alpaca_desk";
  const controller = new AbortController();
  let step = $state(0);
  let heading: HTMLHeadingElement;
  let copied = $state("");
  let session = $state(false);
  let built = $state<boolean | null>(null);
  let blocked = $state<"offline" | "missing" | null>(null);
  let attempts = $state(0);
  let issue = $state<Issue | null>(null);
  let testing = $state(false);
  let verified = $state<{ symbol: string; retrievedAt: number } | null>(null);

  // This endpoint only reports local file presence. Verification takes a separate, explicit request.
  $effect(() => {
    if (step !== 1) return;
    void attempts;
    const check = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    built = null;
    blocked = null;
    session = false;
    async function inspect() {
      try {
        const response = await terminalFetch("/__market/setup/alpaca", {
          signal: check.signal, method: "POST", headers: { "X-Prismatik-Desk": "1" },
          cache: "no-store", credentials: "omit",
        });
        const info = await response.json();
        if (check.signal.aborted) return;
        if (info.error === "offline") { blocked = "offline"; return; }
        if (!response.ok || typeof info.built !== "boolean" || typeof info.session !== "boolean") throw new Error();
        built = info.built;
        session = info.session;
        timer = setTimeout(inspect, 3000);
      } catch {
        if (!check.signal.aborted) blocked = "missing";
      }
    }
    void inspect();
    return () => { check.abort(); clearTimeout(timer); };
  });

  async function goToStep(next: number) {
    step = next;
    issue = null;
    copied = "";
    await tick();
    heading.focus();
  }

  async function copy(command: string) {
    try { await navigator.clipboard.writeText(command); copied = command; }
    catch { copied = "manual"; }
  }

  async function test() {
    if (testing) return;
    testing = true;
    issue = null;
    const result = await requestSnapshot(asset, interval, controller.signal);
    if (controller.signal.aborted) return;
    testing = false;
    if (typeof result === "string") issue = result;
    else verified = { symbol: result.asset, retrievedAt: result.retrievedAt };
  }

  onDestroy(() => controller.abort());
</script>

{#snippet command(text: string)}
  <div class="command">
    <code>{text}</code>
    <button type="button" onclick={() => copy(text)}>
      <svg aria-hidden="true" viewBox="0 0 20 20">
        <rect x="7" y="7" width="10" height="10" rx="1.5" /><path d="M13 5V3H3v10h2" />
      </svg>
      {copied === text ? "Copied" : "Copy"}
    </button>
  </div>
{/snippet}

<section aria-labelledby="setup-title">
  <header>
    <div class="symbol">
      <svg aria-hidden="true" viewBox="0 0 24 24">
        <path d="M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Zm3 4 4 4-4 4m6 0h4" />
      </svg>
    </div>
    <div>
      <span>US stocks / Source setup</span>
      <h2 id="setup-title">Connect Alpaca IEX</h2>
    </div>
    <button type="button" class="close" onclick={cancel} aria-label="Close setup">
      <svg aria-hidden="true" viewBox="0 0 20 20"><path d="m5 5 10 10M5 15 15 5" /></svg>
    </button>
  </header>
  <div class="guide">
    <SetupProgress labels={steps} {step} done={!!verified} />
    <div class="step" aria-live="polite">
      <h3 tabindex="-1" bind:this={heading}>
        {#if step === 0}Get your paper API keys
        {:else if step === 1}{session && !blocked ? "Local session detected" : "Start the private connector"}
        {:else if verified}Alpaca IEX verified
        {:else}Verify the market feed{/if}
      </h3>
      {#if step === 0}
        <p>Sign in to Alpaca or create an account. Open <strong>Paper Trading</strong> and find <strong>API keys</strong> on your dashboard. Generate a key pair if needed.</p>
        <div class="links">
          <a href="https://app.alpaca.markets/" target="_blank" rel="noreferrer">Alpaca dashboard ↗</a>
          <a href="https://docs.alpaca.markets/us/docs/paper-trading" target="_blank" rel="noreferrer">Paper account guide ↗</a>
        </div>
        <dl>
          <dt>Coverage</dt><dd>IEX only. Prices and volume can differ from the consolidated US market.</dd>
          <dt>Access</dt><dd>Read-only market data. This connection cannot place orders.</dd>
          <dt>Session</dt><dd>Four hours by default, or until you close the connector terminal. Paper keys stay in memory.</dd>
        </dl>
      {:else if step === 1}
        {#if blocked}
          <div class="status problem">{issues[blocked]}
            <button type="button" onclick={() => attempts++}>Check again</button>
          </div>
        {:else if session}
          <p class="status ready">Continue to verify IEX. If the check fails, press Ctrl+C in the previous connector terminal and start a new session.</p>
        {:else if built}
          <p class="status ready">Connector installed. Start a session in your terminal.</p>
        {:else if built === null}
          <p class="status">Checking the local connector…</p>
        {/if}
        <p>Open a terminal in the extracted PRISMATIK folder or the source project root. Use Python 3.10 or later. On macOS or Linux, you may need <strong>python3</strong> instead of <strong>python</strong>.</p>
        <details open={built === false}>
          <summary>{built === false ? "Build the connector first" : "First run or missing executable?"}</summary>
          <p>With Rust installed, build the connector once.</p>
          {@render command(build)}
        </details>
        <p>Run the connector and leave the terminal open.</p>
        {@render command(launch)}
        <p>Review the permissions. If authorized, type <strong>ALLOW PAPER</strong> for up to four hours or <strong>ALLOW PAPER UNTIL CLOSE</strong> to keep access while this terminal stays open.</p>
        <p>Enter the paper key ID and secret only at the hidden prompts. Neither session renews automatically.</p>
        {#if copied === "manual"}<p>Select the command text to copy it manually.</p>{/if}
      {:else if verified}
        <p class="status ready">Received the stock watchlist and {verified.symbol} bars at {stamp(verified.retrievedAt)}.</p>
        <p>The desk shows the last trade time separately from when the feed was checked.</p>
      {:else}
        <p>Run the check when the terminal says <strong>“Local IEX relay ready”</strong>. It requests a watchlist snapshot and {asset.symbol} bars from IEX.</p>
        <p>Only request metadata, timestamps and hashes are retained.</p>
        {#if issue}
          <div class="status problem" role="alert">
            {issue === "busy" ? "The provider is busy. Try again shortly." : issues[issue]}
            {#if issue === "credentials" || issue === "denied"}
              <button type="button" onclick={() => goToStep(1)}>Review connector steps</button>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
    <footer>
      <button type="button" disabled={testing} onclick={() => step === 0 || verified ? cancel() : goToStep(step - 1)}>
        {step === 0 || verified ? "Close" : "Back"}
      </button>
      {#if verified}
          <button type="button" class="primary" onclick={finish}>Manage in Feeds →</button>
      {:else if step === 2}
        <button type="button" class="primary" disabled={testing} onclick={test}>
          {testing ? "Checking IEX…" : issue ? "Retry check" : "Test connection"}
        </button>
      {:else}
        <button type="button" class="primary" onclick={() => goToStep(step + 1)}>
          {step === 0 ? "Set up connector" : "Continue to check"} →
        </button>
      {/if}
    </footer>
    <small>Closing the desktop leaves the connector available for relaunch. Pause requests in Feeds or press Ctrl+C in the connector terminal to end access.</small>
  </div>
</section>

<style>
  section { container-type: inline-size; color: var(--color-text-primary); font-size: 14px; }
  header, footer, .command, .links, button, .status { display: flex; align-items: center; gap: 12px; }
  header {
    padding: 18px clamp(14px, 4cqi, 28px);
    border-bottom: 1px solid var(--color-border-default);
    background: var(--color-surface-solid);
  }
  .symbol {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    color: var(--color-brand-primary);
    background: var(--color-brand-primary-soft);
    border: 1px solid color-mix(in srgb, currentColor 24%, transparent);
    border-radius: var(--radius-md);
  }
  svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linejoin: round; stroke-linecap: round; }
  .symbol svg { width: 24px; height: 24px; }
  header span, dt { font: 500 10.5px var(--font-mono); color: var(--color-text-tertiary); text-transform: uppercase; letter-spacing: .08em; }
  header span { color: var(--color-chart-secondary); }
  h2, h3, p, dl, dd { margin: 0; }
  h2, h3 { font-weight: 600; line-height: 1.2; }
  h2 { margin-top: 4px; letter-spacing: -.035em; font-size: clamp(21px, 4cqi, 26px); }
  h3 { font-size: 19px; letter-spacing: -.025em; outline: none; scroll-margin-top: 68px; }
  .guide { max-width: 760px; margin-inline: auto; padding: clamp(16px, 4cqi, 28px); }
  .step { margin: 24px 0; display: grid; gap: 12px; }
  p, dd, .status { color: var(--color-text-secondary); line-height: 1.55; }
  strong { color: var(--color-text-primary); font-weight: 600; }
  .links { flex-wrap: wrap; gap: 10px 18px; margin-bottom: 6px; }
  a, summary { font-size: 13px; font-weight: 500; cursor: pointer; color: var(--color-brand-primary); text-underline-offset: 4px; }
  a:hover, summary:hover { color: var(--color-chart-secondary); }
  dl { display: grid; grid-template-columns: auto 1fr; border-bottom: 1px solid var(--color-border-default); }
  dt, dd { padding: 10px 0; border-top: 1px solid var(--color-border-default); }
  dt { padding-right: 20px; line-height: 20px; }
  dd { font-size: 13px; }
  details { padding-block: 10px; border-block: 1px solid var(--color-border-default); }
  details p { margin-block: 9px; }
  .command {
    justify-content: space-between;
    padding: 5px 5px 5px 12px;
    background: var(--color-surface-0);
    border: 1px solid var(--color-border-default);
    border-radius: var(--radius-sm);
  }
  code { overflow-wrap: anywhere; font: 12px/1.6 var(--font-mono); color: var(--color-chart-secondary); }
  .command button { padding: 6px 8px; gap: 4px; font-size: 12px; }
  .command svg { width: 15px; height: 15px; }
  .status {
    justify-content: space-between;
    flex-wrap: wrap;
    padding: 10px 12px;
    border-left: 2px solid currentColor;
    background: color-mix(in srgb, currentColor 6%, transparent);
    font-size: 13px;
  }
  .problem { color: var(--color-warning); }
  .ready { color: var(--color-up); }
  button {
    color: var(--color-text-primary);
    background: var(--color-surface-2);
    border: 1px solid var(--color-border-default);
    border-radius: var(--radius-sm);
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
    padding: 8px 13px;
    min-height: 36px;
  }
  button:hover { border-color: var(--color-brand-primary); }
  button:disabled { opacity: .6; cursor: wait; }
  .primary { color: var(--color-surface-0); background: var(--color-brand-primary); border-color: transparent; }
  .primary:hover { background: color-mix(in srgb, var(--color-brand-primary), var(--color-text-primary) 14%); }
  .close { margin-left: auto; padding: 8px; }
  footer { justify-content: space-between; }
  small { display: block; margin-top: 16px; font-size: 12px; line-height: 1.45; color: var(--color-text-tertiary); }
  @container (max-width: 450px) {
    .symbol { display: none; }
    .step { margin-block: 18px; }
    footer button { padding-inline: 10px; }
    dt { padding-right: 10px; }
  }
</style>
