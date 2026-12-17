<script lang="ts">
  import { onMount,setContext } from "svelte";
  import { maintainReferences } from "$lib/references";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { CommandPalette, WorkspaceShell } from "@prismatik/ui";
  import ExperiencesNav from "$lib/ExperiencesNav.svelte";
  import { destinations, hasSourcePath, marketLink, stocksDesk } from "$lib/destinations";
  import { instruments } from "$lib/markets";
  import { selected, deskLink, researchLink } from "$lib/selection";
  import ResearchDesk from "../../components/ResearchDesk.svelte";

  let { children } = $props();
  let open = $state(false);
  import { terminalSession } from "$lib/terminalSession";
  onMount(terminalSession);
  onMount(maintainReferences);

  // Only mount routes backed by real inputs. Child components may start IPC or
  // display embedded values as soon as they mount, including on direct links.
  const requirements: Record<string, string> = {
    equity: "This detail view needs verified company information. The US stocks desk supports price history from the IEX exchange.",
    options: "The options chain and volatility surface need a current, authorized options feed with contract details and timestamped quotes.",
    macro: "Macro analysis needs dated economic releases and positioning reports. The release history must include revisions.",
    filings: "Ownership and insider activity need a filings source with issuer identifiers, reporting periods and publication times.",
    asset: "This asset detail view needs verified price history and asset metadata. The market desk lists supported spot pairs.",
    instrument: "Instrument analysis needs a verified symbol mapping and price history for the selected venue.",
    simulation: "Simulation results need a recorded run with a fixed seed and traceable market inputs.",
    calibration: "Calibration needs forecasts paired with their observed outcomes over the same time horizon.",
    models: "Model reports need a registered model version, its training cutoff and a calibration record.",
    analogs: "Historical comparisons need a versioned index of observations available at the time of each comparison.",
    portfolio: "Portfolio analysis needs verified holdings and current prices for the instruments you own.",
    journal: "The journal needs a connected workspace record of your decisions and their supporting evidence.",
    orders: "Order entry is unavailable. It requires an authorized broker, current prices and active risk controls.",
    marketplace: "The marketplace needs a verified registry of components with signatures and license information.",
  };
  const section = $derived(page.route.id?.split("/")[2] ?? "");
  const destination = $derived(destinations.find((item) => item.id === section));
  const title = $derived(destination?.label ?? (section === "asset" ? "Asset details" : "Instrument details"));
  const instrument = $derived(
    section === "asset" || section === "instrument" || section === "equity"
      ? instruments.find((item) => (section !== "equity" || item.market === "stocks") &&
          [item.name, item.symbol].some((key) => key.toLowerCase() === page.params.id?.toLowerCase()))
      : undefined,
  );
  const marketDesk = $derived(instrument ? marketLink(instrument) : section === "equity" ? stocksDesk : "/workspace");
  // The US stocks shortcut and its default instrument intentionally share a URL.
  // Palette keys must remain distinct to keep both searchable.
  const commands = $derived([
    {id:"command",href:deskLink($selected)+"&view=command",label:"Intelligence center",hint:"Copilot · market map · alerts · replay",group:"Workspace"},
    {id:"agents",href:deskLink($selected)+"&view=command&agents=open",label:"Monitoring agents",hint:"Configure conditions and inspect activity",group:"Workspace"},
    {id:"arena",href:deskLink($selected)+"&view=arena",label:"Strategy arena",hint:"Shadow portfolios and benchmarks",group:"Research"},
    {id:"us-news",href:"/workspace?market=stocks&asset=SPY&interval=15&view=news&study=gdelt-us-stocks",label:"US market news",hint:"US trends · GDELT · SPY forecasts",group:"Research"},
    {id:"btc-news",href:"/workspace?market=crypto&asset=BTC&interval=15&view=news&study=gdelt",label:"Bitcoin news",hint:"GDELT · BTC attention study",group:"Research"},
    {id:"compare-news",href:"/workspace?market=stocks&asset=SPY&interval=15&view=news&study=gdelt-us-stocks&panel=sources",label:"Compare news sources",hint:"Finnhub · GDELT · SEC · CPI",group:"Research"},
    {id:"compare-crypto",href:"/workspace?market=crypto&asset=BTC&interval=15&view=news&study=gdelt&panel=sources",label:"Compare crypto news",hint:"Bitcoin · Finnhub · CPI",group:"Research"},
    {id:"risk",href:deskLink($selected)+"&view=risk",label:"Account risk",hint:"Exposure · stress tests · pause entries",group:"Workspace"},
    {id:"paper",href:deskLink($selected)+"&view=paper",label:"Paper trading",hint:"Review simulated orders",group:"Workspace"},
    {id:"performance",href:deskLink($selected)+"&view=performance",label:"Paper performance",hint:"Compare rules, OpenAI and declined trades",group:"Workspace"},
    {id:"watchlists",href:deskLink($selected)+"&view=watchlists",label:"Watchlists",hint:"Search instruments · Live quotes · Manage lists",group:"Markets"},
    {id:"scanner",href:deskLink($selected)+"&view=scanner",label:"Opportunity scanner",hint:"Rank live signals and review the paper queue",group:"Workspace"},
    {id:"spatial",href:deskLink($selected,$selected.market,true),label:"3D market surface",hint:"Return · Range · Volume",group:"Markets"},
    ...destinations.map((item) => ({
      id: item.id, href: item.id==="strategy"||item.id==="backtest"?deskLink($selected)+"&view=strategy":
        item.id==="portfolio"?deskLink($selected)+"&view=risk":item.id==="orders"?deskLink($selected)+"&view=paper":
        item.id==="macro"||item.id==="filings"?researchLink(item.id,$selected) :
        item.id==="equity"?deskLink($selected,"stocks"):item.id==="crypto"?deskLink($selected,"crypto"):item.href,
      label: item.label, group: item.group,
      hint: item.id==="orders"?"Paper only":item.id==="strategy"||item.id==="backtest"?"Compare rules":item.id==="macro"||item.id==="filings"?"Local research":item.id === "integrations" ? "Providers" : hasSourcePath(item.href.split("?")[0]) ? "Market desk" : "Source required",
    })),
    ...instruments.map((item) => ({
      id: marketLink(item), href: marketLink(item)+"&interval="+$selected.interval,
      label: item.name, hint: item.symbol, group: item.market === "stocks" ? "US stocks" : "Crypto",
    })),
  ]);
  function navigate({ id }: { id: string }) {
    const command = commands.find((item) => item.id === id);
    if (command) void goto(command.href);
  }

  setContext("prismatik:open-palette", () => { open = true; });

  function shortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.repeat) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      if (!open && document.querySelector("dialog[open]")) return;
      event.preventDefault();
      open = !open;
    }
  }
</script>

<svelte:window onkeydown={shortcut} />
<svelte:head>
  {#if !hasSourcePath(page.route.id)}<title>{title} · PRISMATIK</title>{/if}
</svelte:head>
{#if hasSourcePath(page.route.id)}
  {@render children()}
{:else if page.route.id==="/workspace/macro" || page.route.id==="/workspace/filings"}
  <WorkspaceShell>
    {#snippet sidebar()}<ExperiencesNav active={section}/>{/snippet}
    {#key section}
      <ResearchDesk mode={section==="macro"?"macro":"filings"}
        symbol={instruments.find(i=>i.market==="stocks" && i.symbol===page.url.searchParams.get("asset"))?.symbol ?? $selected.stocks.symbol} />
    {/key}
  </WorkspaceShell>
{:else}
  <WorkspaceShell>
    {#snippet sidebar()}<ExperiencesNav active={destination?.id ?? "crypto"} />{/snippet}
    <div class="pending">
      <header>
        <span>{destination?.group ?? "Markets"}</span>
        <h1>{title}</h1>
      </header>
      <section aria-labelledby="source-heading">
        <div class="symbol" aria-hidden="true">
          <svg width="34" height="34" viewBox="0 0 24 24">
            <path d={destination?.icon ?? destinations[0].icon} />
          </svg>
          <svg class="lock" width="24" height="24" viewBox="0 0 24 24">
            <rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
          </svg>
        </div>
        <h2 id="source-heading">Source required</h2>
        <p>{requirements[section] ?? "This workspace needs a verified data source before it can display results."}</p>
        <nav aria-label="Data sources and markets">
          <a class="primary" href="/workspace/integrations">Review integrations</a>
          <a href={marketDesk}>
            {instrument ? "View " + instrument.symbol + " on market desk" : "Open market desk"}
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7" /></svg>
          </a>
        </nav>
      </section>
    </div>
  </WorkspaceShell>
{/if}
<CommandPalette bind:open {commands} onSelect={navigate} />

<style>
  .pending { width: min(100%, 1480px); margin: 0 auto; padding: clamp(20px, 3vw, 44px); }
  header span {
    color: var(--color-text-secondary);
    font: 500 var(--font-size-xs) var(--font-mono);
    letter-spacing: .12em;
    text-transform: uppercase;
  }
  h1, h2 { margin: var(--space-2) 0 0; letter-spacing: -.035em; line-height: var(--line-height-tight); }
  h1 { font-size: clamp(1.7rem, 2.6vw, 2.35rem); }
  h2 { font-size: var(--font-size-2xl); }
  section {
    display: grid;
    place-items: center;
    align-content: center;
    gap: var(--space-3);
    min-height: min(56vh, 520px);
    margin-top: var(--space-5);
    padding: var(--space-7) var(--space-4);
    text-align: center;
    border: 1px solid var(--color-border-default);
    border-radius: var(--radius-lg);
    background: radial-gradient(ellipse at 50% 0%, var(--color-brand-primary-soft), transparent 65%), var(--color-surface-1);
  }
  .symbol {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--space-8);
    height: var(--space-8);
    background: var(--color-surface-solid);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    color: var(--color-brand-primary);
  }
  svg { fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linejoin: round; stroke-linecap: round; }
  .lock {
    position: absolute;
    right: -6px;
    bottom: -6px;
    padding: 3px;
    border: 1px solid var(--color-border-default);
    border-radius: var(--radius-sm);
    color: var(--color-text-secondary);
    background: var(--color-surface-2);
  }
  p { max-width: 55ch; margin: 0; color: var(--color-text-secondary); font-size: var(--font-size-md); line-height: var(--line-height-relaxed); }
  nav, a { display: flex; justify-content: center; align-items: center; gap: var(--space-2); }
  nav { flex-wrap: wrap; margin-top: var(--space-3); }
  a {
    min-height: 42px;
    padding: var(--space-2) var(--space-4);
    font-weight: var(--font-weight-semibold);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-sm);
    text-decoration: none;
  }
  a.primary { border-color: var(--color-brand-primary); background: var(--color-brand-primary); color: var(--color-surface-solid); }
  a:hover { box-shadow: 0 0 0 3px var(--color-brand-primary-soft); border-color: var(--color-brand-primary); }
  a:focus-visible { outline: 2px solid var(--color-border-focus); outline-offset: 3px; }
  @media (max-width: 530px) {
    nav, a { width: 100%; }
    section { padding-block: var(--space-6); }
  }
</style>
