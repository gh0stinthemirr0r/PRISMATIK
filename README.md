# ![PRISMATIK](DOCS/prismatik.svg)

**PRISMATIK is a local-first desktop terminal for researching US equities, ETFs and crypto.** Start with a price move, inspect the bars and news behind it, compare strategy signals, then decide whether to record a simulated trade. The current terminal has no route to submit a brokerage order.

[Download for Windows x64](https://github.com/gh0stinthemirr0r/PRISMATIK/releases/latest) · [Build from source](#run-locally) · [User guide](DOCS/TERMINAL_UI.md) · [Feed setup](DOCS/TERMINAL_REVIEW.md) · [Report a vulnerability](SECURITY.md)

> **Preview software.** Market data can be delayed, incomplete or unavailable. Paper results are simulated. A signal, model response or backtest does not establish that a strategy will work in the future.

## Install on Windows

1. In [Releases](https://github.com/gh0stinthemirr0r/PRISMATIK/releases), download the **Windows x64 portable ZIP** and `SHA256SUMS.txt` from the same release. GitHub’s automatic source archives contain code only.
2. In PowerShell, run `Get-FileHash .\PRISMATIK-v0.1.0-windows-x64.zip -Algorithm SHA256` for v0.1.0. Compare the result with the published checksum before extracting it. The preview is unsigned. A matching checksum verifies file integrity and does not authenticate a publisher.
3. Extract the entire ZIP into a new directory. Keep the `terminal` and `scripts` folders beside `PRISMATIK.exe`. Launch **PRISMATIK.exe**. Windows needs the [Microsoft Edge WebView2 runtime](https://v2.tauri.app/reference/webview-versions/). The portable package includes its Node runtime and four Rust workers.
4. Complete the first-run walkthrough. Open **Feeds** to configure the sources you want. An empty chart means there is no verified current observation for the selection. No accounts, credentials, provider approvals or market history ship with the app.

Python 3.10+ is optional for the Alpaca key relay and the standalone news collector. You can explore the interface, configure lists and use local research tools without a ChatGPT account. A supervised paper review has additional requirements described below.

## First session

| To do this | Open | What to expect |
| --- | --- | --- |
| See a cross-market overview | **Home** | The market map links symbols to price history and relative returns. The prism’s colored light is decorative. The data cards identify the feed and observation time. |
| Build a mixed portfolio to follow | **Lists → New list** | Search the core universe, load Kraken’s current USD pairs, or look up an exact US ticker on IEX. Add symbols and select **Subscribe**. |
| Investigate a move | **Markets** or **3D View** | Compare 1, 5, 15 or 60 minute bars. Inspect source evidence, price range and volume. |
| Examine news and economic context | **News** | Explore Bitcoin and US news topics, compare sources and inspect coverage gaps. An unavailable source is different from a measured zero. |
| Compare methods | **Strategy** and **Arena** | Inspect trend, breakout and mean-reversion rules. Eight simulated strategy portfolios can run against a buy-and-hold benchmark. |
| Evaluate a candidate | **Scanner → Paper** | Review the proposed direction, news check, evidence, estimated costs and limits. Approve or decline each paper order yourself. |
| Review your decisions | **Risk** and **Performance** | Set loss and drawdown limits, pause entries, inspect simulated fills and compare declined opportunities. |

**Ctrl+K** or **⌘K** opens Search & Commands. The palette control offers 50 themes. The clock can display device time, UTC or alternate between them. See [keyboard controls and layouts](DOCS/TERMINAL_UI.md).

### Connect data

Each source needs its own authorization. The [feed directory](DOCS/TERMINAL_REVIEW.md) describes 21 connections from 11 providers, the credential or policy each requires, and the limits of the observations it returns. Listing a connection does not mean it is active.

- **Kraken USD spot** — In **Feeds → Kraken → Manage access**, review the scope and select 24 hours or access until revoked if you have permission. Validate, then use the switch. The [public endpoints](https://support.kraken.com/in/articles/360000919986-public-endpoint-examples-you-can-try-them-directly-in-a-web-browser-) require no account keys. The time limit is a local permission choice.
- **Alpaca IEX** — Choose **Set up Alpaca IEX**. With a paper account, run `python -I scripts/connect_alpaca.py` in an interactive terminal from the extracted folder or built source checkout. Enter paper keys only at its hidden prompts. Keep the relay open and select **Test connection**. [IEX covers one exchange](https://docs.alpaca.markets/us/docs/market-data-faq). This feed never sends orders to Alpaca.
- **Context and news** — Follow [provider setup](DOCS/TERMINAL_REVIEW.md#context-feeds) for metrics from Coinbase, CoinGecko, Finnhub, Alpha Vantage, FRED, BLS, CFTC, SEC and GDELT. The [optional news collector](DOCS/INTELLIGENCE.md#local-news-archive) uses separate approval and backoff rules. It stores aggregate observations. Rate limits and coverage gaps can delay or prevent a review.

**Watchlists and strategy coverage differ.** Save up to 20 lists with 200 instruments each. The active subscribed list requests batches of up to 20 symbols per market. Extra discovered symbols are quote-only. Charts, the opportunity scanner and supervised paper workflows use the following core universe.

| Market | Core instruments |
| --- | --- |
| Kraken USD spot | BTC, ETH, SOL, LINK, AVAX |
| Alpaca IEX | AAPL, MSFT, NVDA, TSLA, SPY, QQQ |

### Copilot and supervised paper trading

**Local rules** uses calculations on your computer. It does not run a local language model. You can inspect rule signals without sending them to a model. **OpenAI brief** and **Web research** are optional, account-dependent tools. Review the [sign-in, model selection and data-sharing guide](DOCS/OPENAI.md) before using them. A provider’s availability and plan access can change.

1. Set your own limits in **Risk**. Daily loss and drawdown gates start disabled until configured. Open a fresh authorized price feed.
2. Obtain [qualifying news coverage](DOCS/TRADE_ASSISTANCE.md#required-news-coverage). Choose **Defined rules** for a local direction or **OpenAI** for model-assisted rule selection.
3. **Both modes require an OpenAI news scan for every paper entry and exit.** Sign in for the current session. Inspect the exact request and confirm permission to share its inputs. A news score by itself cannot create a ticket.
4. Review the result. A hold, stale data or unmet requirements can block a ticket. A model cannot approve a fill or set an order amount. Only your explicit approval records a simulated fill in the [local paper ledger](DOCS/TRADE_ASSISTANCE.md).

## Data and privacy

- Lists, interface preferences and feed selections persist locally. Eligible enabled sources resume under current permissions. No approval extends automatically. The desktop connector closes when the app exits. Sign in to ChatGPT again after restarting.
- The Alpaca relay and standalone GDELT collector are separate processes. Stop them separately. Read [what survives a restart](DOCS/TERMINAL_REVIEW.md#what-survives-a-restart) before sharing a computer.
- Local files under `~/.prismatik` can contain observation metadata, hashes, review records, paper decisions and session state. Keep them private. Do not submit keys, raw payloads, login callbacks, ledgers or user profiles in issues.
- For an offline launch in PowerShell, set `$env:PRISMATIK_OFFLINE = "1"` before starting the executable from that shell. This disables the app’s external connectors. Independently launched tools have their own lifetimes.

## Run locally

Use **Node.js 24**, **pnpm 10.13.1**, **Rust 1.88.0** via rustup and the [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/). Python 3.10+ runs the relay scripts, collector and release checks. Build on the target operating system and CPU architecture. The staging script copies the local Node executable.

```sh
git clone https://github.com/gh0stinthemirr0r/PRISMATIK.git
cd PRISMATIK
pnpm install --frozen-lockfile --ignore-scripts
cd apps/desktop
pnpm tauri dev
```

The desktop command starts Vite and prepares the workers. To build an optimized local app without an installer, run `pnpm tauri build --no-bundle -- --locked` from `apps/desktop`. Keep the built executable and its adjacent `terminal/` resources together. The published preview targets Windows x64. Other platforms require their own builds and validation.

For browser development, run the following from the repository root instead of starting a second Vite server.

```sh
cargo build --locked -p prismatik-application --bin market_desk --bin alpaca_desk --bin context_desk --bin paper_desk
pnpm dev
```

Open [the local workspace](http://127.0.0.1:1420/workspace). Keep the development server on loopback. A static web host cannot run the local connectors, model sign-in or paper engine.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| A chart is blank | In **Feeds**, check the permission expiry, validation result and switch. Wait for a fresh observation. Offline mode blocks external connectors. |
| A symbol has a quote but no chart | Check the core instrument table above. Discovering a ticker extends watchlist coverage only. |
| The desktop reports a missing connector | Extract the complete ZIP into a new folder. Verify the checksum and keep `terminal/` alongside the executable. |
| A paper review is blocked | Check data freshness, the signed-in session, matching news coverage, the per-scan sharing choice and active risk limits. |
| Port 1420 is busy | Use one development server at a time. The portable app uses its own private IPC channel. |

## How the project fits together

| Directory | Responsibility |
| --- | --- |
| [apps/desktop](apps/desktop/) | SvelteKit workspace, Three.js views, provider routing, Tauri shell and private desktop IPC |
| [crates](crates/) | Rust domain logic, determinism, evidence, strategy, risk, storage and application workers |
| [packages](packages/) | Shared UI, design tokens, chart contracts and API bindings |
| [scripts](scripts/) | Local relays, collection, release inventory and verification helpers |
| [services](services/) | Separate research tools and sidecars |
| [legacy-v0.1](legacy-v0.1/) | Archived earlier project. It has separate execution code and is excluded from the desktop distribution. |

## Verify changes

Run these checks from the root after installing dependencies. Set `PRISMATIK_OFFLINE=1` to keep provider connections disabled during verification.

```sh
pnpm --filter @prismatik/desktop test:unit
pnpm tokens:contrast
pnpm check
pnpm build
cargo test --locked -p prismatik-market-data --lib --test adapter_conformance
cargo test --locked -p prismatik-application --bin market_desk --bin alpaca_desk --bin context_desk --bin paper_desk
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --lib
python -I -B scripts/test_connect_alpaca.py
python -I -B scripts/test_collect_news.py
python -I -B scripts/test_export_source.py
python -I -B scripts/export_source.py --check
```

These checks target the desktop preview. [Verification scope](DOCS/TERMINAL_REVIEW.md#verification-scope) describes the broader workspace, offline test data and unverified integrations. Some experimental targets still refer to APIs that have changed. A successful desktop build does not imply all workspace targets pass.

## Contributing and licensing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Use [the release checklist](RELEASE.md) before distributing a build. PRISMATIK’s first-party code, including the archived legacy code, is licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) and the portable ZIP’s third-party notices. The license does not grant rights to market data, news content, third-party software or provider services.
