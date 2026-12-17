type DeskInstrument = { market: "stocks" | "crypto"; symbol: string };

export function marketLink(instrument: DeskInstrument): string {
  return "/workspace?market=" + instrument.market + "&asset=" + encodeURIComponent(instrument.symbol);
}

export const stocksDesk = marketLink({ market: "stocks", symbol: "AAPL" });

// These are exact SvelteKit route IDs. Never allow a parent prefix to expose
// disconnected child views, including asset and equity detail routes.
export function hasSourcePath(routeId: string | null): boolean {
  return routeId === "/workspace" || routeId === "/workspace/integrations";
}

// One inventory drives the rail, compact navigation and keyboard palette.
export const destinations = [
  { id: "crypto", label: "Crypto", group: "Markets", icon: "M3 12h4l3-8 4 16 3-8h4" },
  { id: "equity", label: "US stocks", group: "Markets", icon: "M3 4v16h18M7 14l5-6 4 3 5-7" },
  { id: "options", label: "Options", group: "Markets", icon: "M5 3v3m0 9v6M3 6h4v9H3zM12 3v8m0 6v4m-2-10h4v6h-4zM19 3v2m0 7v9M17 5h4v7h-4z" },
  { id: "macro", label: "Macro", group: "Markets", icon: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3Q4 12 12 21Q20 12 12 3Z" },
  { id: "filings", label: "Filings", group: "Markets", icon: "M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h6" },
  { id: "strategy", label: "Strategy", group: "Research", icon: "M3 5h6v6H3zM15 13h6v6h-6zM9 8h9v5M6 11v5h9" },
  { id: "backtest", label: "Backtest", group: "Research", icon: "M3 10a9 9 0 1 1 1 7M3 5v6h6M12 7v5l3 2" },
  { id: "simulation", label: "Simulation", group: "Research", icon: "M2 13Q9 12 12 8T22 4M2 13q7-1 11 2t9 4M2 13q7-1 11 0t9-2" },
  { id: "calibration", label: "Calibration", group: "Research", icon: "M3 17a10 10 0 1 1 18 0M12 16l5-7M7 12l-2-1m7-5v2" },
  { id: "models", label: "Models", group: "Research", icon: "M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10" },
  { id: "analogs", label: "Analogs", group: "Research", icon: "M14 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm8 0a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z" },
  { id: "portfolio", label: "Portfolio", group: "Workspace", icon: "M10 3a9 9 0 1 0 11 11H10zM14 2v8h8a9 9 0 0 0-8-8Z" },
  { id: "journal", label: "Journal", group: "Workspace", icon: "M4 5q0-2 2-2h13v15H6q-4 1 0 3h13M4 5v14M8 3v15" },
  { id: "orders", label: "Orders", group: "Workspace", icon: "M3 7h17l-4-4m5 14H4l4 4M4 17l4-4M20 7l-4 4" },
  { id: "marketplace", label: "Marketplace", group: "Workspace", icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" },
  { id: "integrations", label: "Integrations", group: "Workspace", icon: "M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4" },
].map((item) => ({
  ...item,
  href: item.id === "crypto" ? "/workspace" : item.id === "equity" ? stocksDesk : "/workspace/" + item.id,
}));
