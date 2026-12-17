import {topics,newsIds,releases} from "./context.ts";
// The native test_integration command is not registered or budget-governed.
// Neither a Tauri runtime nor a previous successful check grants that capability.
export const INTEGRATION_CHECKS_ENABLED = false;

export const CATEGORIES = ["All", "Market data", "Macro & filings", "Broker", "Information"] as const;
export type CategoryFilter = (typeof CATEGORIES)[number];

export type CredentialField = {
  id: "apiKey" | "apiSecret" | "contactEmail";
  label: string;
  type: "password" | "email" | "text";
  help: string;
  required: boolean;
};

export type IntegrationDefinition = {
  id: string;
  name: string;
  category: Exclude<CategoryFilter, "All">;
  code: string;
  availability: "Public API" | "IEX only" | "Context feed";
  scope: string;
  nextStep: string;
  /** Exact contextual query available on this connector. */
  probe?: string;
  accent: string;
  description: string;
  capabilities: string[];
  credentialFields: CredentialField[];
  modes?: Array<{ id: string; label: string; help: string }>;
  docsUrl: string;
  privacy: string;
  cadence: string;
};

export type SavedIntegration = {
  providerId: string;
  // Legacy storage names describe a single past check, never a live session.
  status: "connected" | "error";
  mode: string;
  connectedAt: string;
};

export const INTEGRATIONS: IntegrationDefinition[] = [
  {
    id: "kraken",
    name: "Kraken",
    code: "KR",
    availability: "Public API",
    scope: "The market desk reads public spot tickers and candles when the operator policy permits access and updates are switched on.",
    nextStep: "Validate a watchlist and BTC candles, then use the switch in Feeds.",
    category: "Market data",
    accent: "#9681ff",
    description: "Read-only cryptocurrency spot prices and price history for supported pairs.",
    capabilities: ["Spot quotes", "OHLC candles", "Crypto markets"],
    credentialFields: [],
    docsUrl: "https://docs.kraken.com/api-reference/market-data/get-ticker-information",
    privacy: "Public market requests require no account credentials.",
    cadence: "Spot REST · /0/public/Ticker and /0/public/OHLC",
  },
  {
    id: "alpaca",
    name: "Alpaca IEX",
    code: "AL",
    availability: "IEX only",
    scope: "The US stocks desk covers the IEX exchange only. Prices and volume may differ from consolidated US market data. This connection cannot place orders.",
    nextStep: "Open the guided Alpaca setup, then activate the validated feed under Feeds. Paper keys stay in the local connector.",
    category: "Broker",
    accent: "#ffd23f",
    description: "Read-only US equity market data from the Investors Exchange through Alpaca.",
    capabilities: ["US stocks", "IEX price history", "Equity bars"],
    credentialFields: [
      {
        id: "apiKey",
        label: "API key ID",
        type: "password",
        help: "Sent as APCA-API-KEY-ID.",
        required: true,
      },
      {
        id: "apiSecret",
        label: "API secret",
        type: "password",
        help: "Sent as APCA-API-SECRET-KEY.",
        required: true,
      },
    ],
    docsUrl: "https://docs.alpaca.markets/us/docs/about-market-data-api",
    privacy: "Paper keys stay in the local connector. This directory has no account or order controls.",
    cadence: "IEX market data only",
  },
  {
    id: "coingecko",
    name: "CoinGecko",
    code: "CG",
    availability: "Context feed",
    scope: "CoinGecko Demo price for Bitcoin in USD with its provider update time.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "BTC spot",
    category: "Market data",
    accent: "#8ac53f",
    description: "CoinGecko Demo price for Bitcoin in USD with its provider update time.",
    capabilities: ["BTC price", "Provider update time"],
    credentialFields: [
      {
        id: "apiKey",
        label: "Demo API key",
        type: "password",
        help: "Sent as x-cg-demo-api-key from the desktop process.",
        required: true,
      },
    ],
    docsUrl: "https://docs.coingecko.com/demo/reference/simple-price",
    privacy: "The local connector sends the Demo key to CoinGecko.",
    cadence: "5 min",
  },
  {
    id: "coinbase",
    name: "Coinbase Advanced",
    code: "CB",
    availability: "Context feed",
    scope: "Coinbase Advanced public BTC-USD product price. Retrieval time is the only observation clock.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "BTC-USD spot",
    category: "Market data",
    accent: "#4f7cff",
    description: "Coinbase Advanced public BTC-USD product price. Retrieval time is the only observation clock.",
    capabilities: ["Product price", "USD market"],
    credentialFields: [],
    docsUrl: "https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/public/get-public-product",
    privacy: "This connection uses public scope and stores no Coinbase credential.",
    cadence: "5 min",
  },
  {
    id: "alpha-vantage",
    name: "Alpha Vantage",
    code: "AV",
    availability: "Context feed",
    scope: "Apple GLOBAL_QUOTE with its latest trading day. The quote can be end of day, depending on the plan.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "AAPL quote",
    category: "Market data",
    accent: "#f4b942",
    description: "Apple GLOBAL_QUOTE with its latest trading day. The quote can be end of day, depending on the plan.",
    capabilities: ["Apple quote", "Trading date"],
    credentialFields: [
      {
        id: "apiKey",
        label: "API key",
        type: "password",
        help: "Sent with the AAPL quote request.",
        required: true,
      },
    ],
    docsUrl: "https://www.alphavantage.co/documentation/#latestprice",
    privacy: "The key is transmitted to Alpha Vantage for validation and is not persisted by PRISMATIK.",
    cadence: "2 hours",
  },
  {
    id: "finnhub",
    name: "Finnhub",
    code: "FH",
    availability: "Context feed",
    scope: "Apple quote with the provider timestamp. Access and delay can depend on the plan.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "AAPL quote",
    category: "Market data",
    accent: "#58c5a7",
    description: "Apple quote with the provider timestamp. Access and delay can depend on the plan.",
    capabilities: ["Equity quote", "Provider time"],
    credentialFields: [
      {
        id: "apiKey",
        label: "API token",
        type: "password",
        help: "The adapter expects a Finnhub token.",
        required: true,
      },
    ],
    docsUrl: "https://finnhub.io/docs/api",
    privacy: "This directory does not collect a Finnhub token.",
    cadence: "5 min",
  },
  {
    id: "fred",
    name: "FRED / ALFRED",
    code: "FR",
    availability: "Context feed",
    scope: "Most recent non-missing DGS10 value in the current vintage. This check does not retrieve an ALFRED revision history.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "10Y Treasury yield",
    category: "Macro & filings",
    accent: "#4aa8ff",
    description: "Most recent non-missing DGS10 value in the current vintage. This check does not retrieve an ALFRED revision history.",
    capabilities: ["DGS10", "US Treasury yield"],
    credentialFields: [
      {
        id: "apiKey",
        label: "32-character API key",
        type: "password",
        help: "Validated against the DGS10 series metadata endpoint.",
        required: true,
      },
    ],
    docsUrl: "https://fred.stlouisfed.org/docs/api/fred/series_observations.html",
    privacy: "The local connector sends the key to FRED on checks and enabled refreshes.",
    cadence: "1 hour",
  },
  {
    id: "sec-edgar",
    name: "SEC EDGAR",
    code: "SE",
    availability: "Context feed",
    scope: "Apple XBRL total assets from a reported 10-K or 10-Q period, including amendments. The date is the period end.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "Apple total assets",
    category: "Macro & filings",
    accent: "#aa8cff",
    description: "Apple XBRL total assets from a reported 10-K or 10-Q period, including amendments. The date is the period end.",
    capabilities: ["Company concept", "Apple XBRL assets"],
    credentialFields: [
      {
        id: "contactEmail",
        label: "Organization User-Agent",
        type: "email",
        help: "SEC fair-access policy requires a declared User-Agent contact.",
        required: true,
      },
    ],
    docsUrl: "https://www.sec.gov/search-filings/edgar-application-programming-interfaces",
    privacy: "The SEC receives the configured organization and role contact in the User-Agent header.",
    cadence: "2 hours",
  },
  {
    id: "cftc",
    name: "CFTC",
    code: "CT",
    availability: "Context feed",
    scope: "Latest legacy futures-only positioning report for COMEX gold, code 088691. Report dates can predate publication.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "Gold futures open interest",
    category: "Macro & filings",
    accent: "#45cfe0",
    description: "Latest legacy futures-only positioning report for COMEX gold, code 088691. Report dates can predate publication.",
    capabilities: ["Gold positioning", "Open interest"],
    credentialFields: [],
    docsUrl: "https://publicreporting.cftc.gov/Commitments-of-Traders/Legacy-Futures-Only/6dca-aqww",
    privacy: "Public reports require no account credentials.",
    cadence: "6 hours",
  },
  {
    id: "gdelt",
    name: "GDELT · Bitcoin",
    code: "GD",
    availability: "Context feed",
    scope: "Bitcoin news coverage in completed 15-minute intervals, normalized against global coverage when available. No article text, links or headlines are retained.",
    nextStep: "Configure local access, validate a sample and turn on this read-only Home tile. It cannot supply paper prices or signals.",
    probe: "Bitcoin news mentions",
    category: "Information",
    accent: "#f06cff",
    description: "Compare unusual Bitcoin news coverage with subsequent BTC moves in Strategy Arena.",
    capabilities: ["Bitcoin mentions", "Article count", "Attention study"],
    credentialFields: [],
    docsUrl: "https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/",
    privacy: "Connectivity validation only. Enabling collection still requires a registered source policy.",
    cadence: "20 min",
  },
  ...newsIds.filter(id=>id!=="gdelt").map((id,index):IntegrationDefinition=>({
    id, name: "GDELT · "+topics[id].metric, code:"G"+(index+1), category:"Information",
    availability:"Context feed", probe:topics[id].metric, accent:"#c595ff",
    scope:"Coverage of "+topics[id].metric+" in US-based news outlets. Counts matching articles in completed 15-minute intervals. Outlet location does not establish where events happened.",
    description:"Trending US news · Compare coverage with SPY moves. Requires a separate approved source policy.",
    nextStep:"Validate the topic, then enable it to track attention and test the next hour’s SPY moves.",
    capabilities:["US news","GDELT","SPY","Attention study","Trends"], credentialFields:[],
    docsUrl:"https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/",
    privacy:"Aggregate counts only. Each topic has its own policy. All topics share the provider request budget.",
    cadence:"20 min",
  })),
  ...(["finnhub-news", "finnhub-crypto"] as const).map((id):IntegrationDefinition=>({
    id, name: "Finnhub · "+releases[id].metric, code: id==="finnhub-news"?"FM":"FC",
    category:"Information", availability:"Context feed", probe:releases[id].metric, accent:"#49dab1",
    scope:"Unique items on the recent "+(id==="finnhub-news"?"general market":"crypto")+" news page during the last completed UTC hour. A check requires publications on both sides of that hour.",
    description:"Hourly publication counts for cross-source event studies. Coverage depends on the page returned.",
    capabilities:["News","Hourly volume","Source comparison"],cadence:"15 min",
    credentialFields:[{id:"apiKey",label:"News API key",type:"password",help:"Used only for this Finnhub category.",required:true}],
    nextStep:"Confirm your data rights for this category and set up a dedicated news policy and key.",
    docsUrl:"https://finnhub.io/docs/api/market-news",
    privacy:"Article text, links, IDs and publisher names stay out of the workspace and archive.",
  })),
  {
    id:"bls-cpi",name:"BLS · Consumer prices",code:"CP",category:"Macro & filings",availability:"Context feed",
    probe:releases["bls-cpi"].metric,accent:"#6ebaff",cadence:"6 hours",
    scope:"US all-items CPI-U, unadjusted. The index describes a month. PRISMATIK timestamps changes when first received.",
    description:"Compare monthly inflation releases with market news and price reactions.",
    capabilities:["Economic releases","Inflation","CPI-U"],credentialFields:[],
    nextStep:"Review access to the public BLS API and configure a policy for series CUUR0000SA0.",
    docsUrl:"https://www.bls.gov/developers/api_signature.htm",
    privacy:"Public series. Only metadata and a response digest are retained on disk.",
  },
  {
    id:"sec-filings",name:"SEC · Apple disclosures",code:"8K",category:"Macro & filings",availability:"Context feed",
    probe:releases["sec-filings"].metric,accent:"#eab96a",cadence:"1 hour",
    scope:"Count of distinct Apple 8-K submissions on the most recent filing day. Excludes amendments. The date alone cannot establish when the market saw a filing.",
    description:"Track changes in AAPL regulatory disclosures for comparison with financial news.",
    capabilities:["EDGAR","Regulatory filings","8-K","AAPL"],
    credentialFields:[{id:"contactEmail",label:"SEC User-Agent",type:"text",help:"Organization and monitored role address.",required:true}],
    nextStep:"Configure a separate submissions policy and an approved SEC User-Agent.",
    docsUrl:"https://www.sec.gov/search-filings/edgar-application-programming-interfaces",
    privacy:"Only filing counts and dates reach the workspace. The contact stays in the local connector and SEC request.",
  },
];

export const INTEGRATION_STORAGE_KEY = "prismatik-integrations-v1";

export function accessLabel(provider: IntegrationDefinition): string {
  if (!provider.credentialFields.length) return "Public";
  if (provider.credentialFields.length > 1) return "Key + secret";
  return provider.credentialFields[0].id === "contactEmail" ? "User-Agent" : "API key";
}

export function filterIntegrations(search: string, category: CategoryFilter, publicOnly: boolean) {
  const terms = search.trim().toLowerCase().split(/\s+/);
  return INTEGRATIONS.filter((provider) => {
    const brokerFeed = category === "Market data" && provider.category === "Broker" && provider.availability === "IEX only";
    if (category !== "All" && provider.category !== category && !brokerFeed) return false;
    if (publicOnly && provider.credentialFields.length) return false;
    const text = [
      provider.name, provider.category, provider.description, provider.availability,
      ...provider.capabilities, provider.probe ?? provider.cadence, accessLabel(provider),
    ].join(" ").toLowerCase();
    return terms.every((term) => term==="us" ? /\bus\b/.test(text) : text.includes(term));
  });
}

/** Only keep known, dated check metadata. Never render or re-save stored messages or secrets. */
export function parseCheckHistory(raw: string | null): Record<string, SavedIntegration> {
  const history: Record<string, SavedIntegration> = {};
  if (!raw) return history;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return history;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return history;
  for (const provider of INTEGRATIONS) {
    if (!provider.probe) continue;
    const entry = (value as Record<string, unknown>)[provider.id];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { providerId, mode, status, connectedAt } = entry as Record<string, unknown>;
    if (providerId !== provider.id || (status !== "connected" && status !== "error")) continue;
    if (typeof mode !== "string" || !(provider.modes?.some((item) => item.id === mode) ?? mode === "public")) continue;
    if (typeof connectedAt !== "string" || !Number.isFinite(Date.parse(connectedAt))) continue;
    if (new Date(connectedAt).toISOString() !== connectedAt) continue;
    history[provider.id] = { providerId, mode, status, connectedAt };
  }
  return history;
}
