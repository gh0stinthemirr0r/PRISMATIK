# PRISMATIK terminal review

## What the desk can show

The [integration directory](../apps/desktop/src/lib/integrations.ts) lists **21 feeds from 11 providers**. Two supply the [market desk](../apps/desktop/src/lib/markets.ts) and [custom watchlists](TERMINAL_UI.md#build-a-watchlist). The other 19 supply context. Each feed requires its own active source policy. Operator-authorized live checks verified Kraken quotes, OHLC bars, USD pair discovery and a batch of quotes. Alpaca tests used offline responses and the missing-connector path. Its live feed still needs a user's paper credentials and authorization.

| Readiness | Sources | What an operator can infer |
| --- | --- | --- |
| Market desk | [Kraken](../crates/prismatik-application/src/bin/market_desk.rs) | Five USD spot pairs with bars. The newest candle is provisional. Additional online USD spot pairs from the validated directory support quotes only. |
| Market desk | [Alpaca IEX](../crates/prismatik-application/src/bin/alpaca_desk.rs) | Four stocks and two ETFs with bars. Additional US tickers require exact snapshot checks. [IEX covers one exchange](https://docs.alpaca.markets/us/docs/market-data-faq), so volume can differ from the US consolidated tape. |
| Context | Coinbase Advanced, CFTC | The BTC-USD product and gold futures open interest checks passed once on 2026-12-17 UTC. This does not grant recurring access. |
| Context | Bureau of Labor Statistics (BLS) | One live CPI-U check passed on a fresh build. The operator approved only that check. Recurring collection requires separate review. |
| Context | GDELT | Bitcoin coverage feeds the [prospective study](INTELLIGENCE.md#gdelt-and-bitcoin) when available. Initial checks on 2026-12-17 UTC encountered HTTP 429. Consult the local collector for current status. |
| Context | CoinGecko, Finnhub quotes and news, Alpha Vantage, FRED / ALFRED, SEC EDGAR assets and filings | Offline response tests only. Live checks require local setup and authorization. |

The [shared ingestion path](../crates/prismatik-application/src/bin/market_desk/shared.rs) retains request metadata, observation times and payload hashes. A hash can verify matching bytes if they become available again. It cannot reconstruct a historical chart. IEX last trades can predate the latest retrieval, especially outside trading hours. Kraken's REST ticker has no trade timestamp. A ticker and a bar come from separate observations, so the displayed last price can differ from a bar close.

## Run the local desk

Use Node.js 24, pnpm 10.13.1 and the repository's Rust toolchain. For native development, install the platform prerequisites for Tauri 2. Start in the repository root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
cd apps/desktop
pnpm tauri dev
```

The [Tauri build hooks](../apps/desktop/src-tauri/tauri.conf.json) run [the staging script](../apps/desktop/scripts/build-terminal.mjs) with `--debug` for development. It builds `market_desk`, `alpaca_desk`, `context_desk` and `paper_desk` with the locked Rust dependencies, bundles the connector code and copies the build machine's Node executable into `src-tauri/target/terminal`. The development UI uses Vite. For a local release build, run `pnpm tauri build` from `apps/desktop`. That hook builds the web assets and stages release binaries with `--release`. The runtime must match the target platform. The resource set excludes user policies, keys, logins and account files.

The [native shell](../apps/desktop/src-tauri/src/terminal.rs) starts one [local connector host](../apps/desktop/native-terminal.ts) on setup. The webview sends allowlisted requests over Tauri IPC and the shell uses private standard input and output pipes. The host opens no general HTTP service. Failed native requests never fall back to browser HTTP. An interrupted paper approval can have reached the ledger, so check **Latest activity** before requesting another. The next request can start a fresh host if the previous one exited.

On normal exit the shell closes its pipe. The host cancels requests, releases session resources and stops its managed connectors. The shell waits about three seconds before forcibly ending its own unresponsive child. The Alpaca key relay and GDELT collector run independently. ChatGPT sign-in also uses a temporary local callback.

For **browser development**, run the install command above once, then use these commands from the repository root.

```sh
cargo build --locked -p prismatik-application --bin market_desk --bin alpaca_desk --bin context_desk --bin paper_desk
pnpm --filter @prismatik/desktop dev
```

Open [the workspace](http://127.0.0.1:1420/workspace). The [browser bridge](../apps/desktop/market-bridge.ts) runs in the local development or preview server and requires the exact loopback origin. Keep this server private. A static copy alone cannot connect. In either launch mode, setting `PRISMATIK_OFFLINE=1` before startup blocks external feed requests, ChatGPT and paper proposals. The local paper account remains readable. Stop any independent collector and relay separately.

## Market permissions

**Kraken public USD spot.** In **Feeds → Kraken → Review access**, check the source terms and your authority to read the public pair directory, quotes and candles. Choose **24 hours** for a time-limited review or explicitly select **Until revoked** for standing access. Only confirm if authorized. Approval records a [local review](../apps/desktop/kraken-review.ts) under `~/.prismatik/kraken/reviews` and can trigger a read-only check. The managed store keeps metadata under `~/.prismatik/kraken/observations`. No account key is needed.

The switch pauses price requests. To withdraw a local grant use **Manage access → Revoke permission → Confirm revocation**. A 24-hour grant expires on its original deadline. Standing permission survives restarts until withdrawn. Neither option silently renews a grant. Revoking access preserves previous observation metadata.

Operators can instead supply an external policy before launch. Point `PRISMATIK_KRAKEN_POLICY` to the absolute path of a separately reviewed JSON file and `PRISMATIK_MARKET_STORE` to a private absolute directory outside the checkout. Use source ID `kraken-spot-public`, a positive integer version, acquisition `api`, retention `metadata_only` and redistribution `prohibited`. Supply the actual reviewer, review reference and RFC 3339 review and validity timestamps in the [policy format](../crates/prismatik-application/src/bin/market_desk/shared.rs). No approved policy ships in the repository. The app cannot edit an external policy.

**Alpaca IEX.** Open [Alpaca setup](http://127.0.0.1:1420/workspace?market=stocks&setup=alpaca) from US stocks or Feeds. Use a [paper account](https://docs.alpaca.markets/us/docs/paper-trading). Both launch modes need the [separate local key relay](../scripts/connect_alpaca.py) and Python 3.10 or later. The portable Windows ZIP includes the relay script and the `terminal/alpaca_desk.exe` worker. Run the script from the extracted folder. From a source checkout the script looks in `target/debug`, so run `cargo build --locked -p prismatik-application --bin alpaca_desk` first.

From the root in an interactive terminal run `python -I scripts/connect_alpaca.py`. Review the permissions and choose a duration only if authorized.

| At the authorization prompt | Access ends |
| --- | --- |
| `ALLOW PAPER` | After four hours by default, or earlier if you stop the relay |
| `ALLOW PAPER UNTIL CLOSE` | When you stop the relay or close its terminal, with no four-hour cutoff |

Enter both paper keys only at the hidden prompts. Avoid live keys, chat, shell arguments and Vite environment files. The keys stay in memory. Keep the terminal open and select **Test connection**. Closing and reopening PRISMATIK can reuse the same running relay within the original approval. No session extends itself. Press Ctrl+C in the relay terminal to end access. Starting a new session requires fresh approval and key entry.

The relay waits for authenticated local requests and does no polling of its own. The [Alpaca transport](../crates/prismatik-application/src/bin/market_desk/shared.rs) keeps no idle provider connections. An in-flight request can still finish after a desktop disconnect. Observation metadata stays under `~/.prismatik/observations`. A forced termination can leave a stale session descriptor or temporary review file. Confirm the previous relay has stopped before retiring its `~/.prismatik/alpaca-session.json` file.

The visible core desk leaves 15 seconds between successful polls. Switching off clears displayed values and stops new requests. An in-flight observation can still produce a metadata record. The UI discards late responses and suppresses snapshots after 45 seconds. [Kraken OHLC](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) includes an unfinished bar. The 24-hour range differs from the change since UTC midnight.

## What survives a restart

| Item | Restart behavior |
| --- | --- |
| Market switches | [Local preferences](../apps/desktop/src/lib/feed.ts) save explicit choices in the same app or browser profile. With no saved choice crypto defaults on and stocks off. Each request still needs current authorization. |
| Recurring context | The [11 eligible non-GDELT feeds](../apps/desktop/src/lib/contextPreferences.ts) remember manual enablement and the last attempt. The visible workspace checks setup and respects the previous refresh schedule. A one-time validation saves no recurring choice. |
| Watchlists | Local storage holds names, symbols and the ID of the subscribed list. Only the same nonempty active list can resume on returning to **Lists**, with a matching enabled feed. Pausing, switching lists or emptying it clears the subscription. Prices never persist. |
| ChatGPT | Device registration can persist. Sign in again after reload, in another tab or after relaunch. Authentication and pending approvals are session-scoped. |
| Alpaca and GDELT | A running relay or separately authorized collector can outlive the app. Neither is launched or renewed by restoring switches. The Alpaca relay keeps its original four-hour deadline or explicit terminal-lifetime approval. |
| Paper ledger | The local ledger and account limits persist independently of feeds. Verify recorded activity after an interruption. |

## Context feeds

These steps apply to individual metrics. The [24-hour GDELT collector](INTELLIGENCE.md#local-news-archive) has a separate aggregate grant and owns the request budget while active. Topic switches then control workspace use of its observations. Direct checks remain subject to their own policy when the collector is inactive.

Use [Feeds](http://127.0.0.1:1420/workspace/integrations) to search and compare all 11 providers. A market switch appears after a verified watchlist and candle response. Enabled market connections recheck after 30 seconds on this visible page. The 19 [context sources](../crates/prismatik-application/src/bin/context_desk/endpoints.rs) each supply one metric. The observation time tells you when PRISMATIK received the response. The source date can refer to an earlier interval, reporting period or filing day.

| Policy source ID | Checked data | Local credential | Refresh when on |
| --- | --- | --- | --- |
| `coinbase` | BTC-USD product price, no provider time | None | 5 min |
| `coingecko` | BTC in USD, provider update time | Demo key | 5 min |
| `finnhub` | AAPL quote and time | Key | 5 min |
| `finnhub-news` | [General market news](https://finnhub.io/docs/api/market-news), unique items in the previous completed UTC hour | `PRISMATIK_FINNHUB_NEWS_KEY` | 15 min |
| `finnhub-crypto` | Crypto news, unique items in the previous completed UTC hour | `PRISMATIK_FINNHUB_CRYPTO_KEY` | 15 min |
| `alpha-vantage` | AAPL latest trading day quote | Key | 120 min |
| `fred` | DGS10, latest available US ten-year yield | Key | 60 min |
| `bls-cpi` | [US all-items CPI-U](https://www.bls.gov/cpi/factsheets/cpi-series-ids.htm), unadjusted monthly index `CUUR0000SA0` | None | 6 hours |
| `sec-edgar` | Apple reported assets, period end | Organization and role email for User-Agent | 120 min |
| `sec-filings` | [Apple 8-K submissions](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) on the latest 8-K filing day | `PRISMATIK_SEC_FILINGS_KEY` for User-Agent | 1 hour |
| `cftc` | Gold futures open interest and report date | None | 360 min |
| `gdelt` | Bitcoin coverage, latest completed interval | None | 20 min |
| `gdelt-us-stocks`, `gdelt-us-jobs`, `gdelt-us-prices`, `gdelt-us-energy`, `gdelt-us-tech`, `gdelt-us-trade`, `gdelt-us-weather` | [Seven US outlet coverage studies](INTELLIGENCE.md#us-coverage-and-local-replay) | None | 20 min per enabled topic, staggered |

1. Review the source terms, permissions, budget and retention before enabling recurring access. Use the metadata-only policy format described above with the exact source ID in this table. Keep each reviewed policy in a separate private file. A one-time check does not enable refresh.
2. Set `PRISMATIK_MARKET_STORE` and `PRISMATIK_<ID>_POLICY` to absolute local paths outside the checkout. Uppercase the ID and replace hyphens with underscores. The four news and release policies use `PRISMATIK_FINNHUB_NEWS_POLICY`, `PRISMATIK_FINNHUB_CRYPTO_POLICY`, `PRISMATIK_BLS_CPI_POLICY` and `PRISMATIK_SEC_FILINGS_POLICY`. Set `PRISMATIK_<ID>_KEY` where required. SEC filings require an approved organization and monitored role email for the User-Agent. Finnhub quote and SEC assets settings cannot unlock these additional feeds. Configure these values in the private environment used to launch the app or local server. Keep them out of Vite public variables, shell history and the repository.
3. Restart the app or server and choose **Recheck setup**. **Validate** requests a sample under the current policy. A valid response unlocks the switch for 45 seconds. The [bridge](../apps/desktop/context-bridge.ts) spaces BLS attempts at least one hour apart, including manual checks. Its [scheduled refresh](../apps/desktop/src/lib/feedPolicy.ts) runs every six hours. Other sources have a one-minute minimum. All eight GDELT topics share a cooldown on the same connector host. A rate-limit response pauses all eight for at least five minutes. Respect longer provider limits.
4. Enable a context feed to display dated readings on Home and refresh them while the workspace is visible. A failed refresh clears the reading. A transient outage can leave a recurring non-GDELT feed enabled until its next scheduled attempt. Missing credentials, policy failures and access denials disable it. No context reading supplies a fill price or authorizes a ticket. Direct checks retain readings in memory and store only timestamps, request metadata and hashes on disk.

### Reading the news and release metrics

The [source decoders](../crates/prismatik-application/src/bin/context_desk/events.rs) keep article text, links, item IDs and filing details out of the workspace.

- **Finnhub** counts distinct IDs on the returned page. The timestamp marks the start of the previous completed UTC hour. A check requires a publication before that hour and another at or after its end. An incomplete page fails validation. Multiple checks within an hour can describe the same window.
- **BLS** reports an index level. The first of the month identifies the reference month. The decoder accepts only the latest monthly value within the previous three completed months and excludes annual averages.
- **SEC** counts distinct Apple 8-K filings on the latest qualifying day within 120 days. It excludes 8-K/A amendments. The filing day alone cannot establish when the public first saw a disclosure.

## Run a paper session

Open [Paper](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=5&view=paper) with an authorized price feed and [qualifying news coverage](TRADE_ASSISTANCE.md#required-news-coverage). **Defined rules** and **OpenAI** both require [ChatGPT in the same tab](OPENAI.md#paper-review) and permission for each news scan, including exits and Scanner reviews. The request includes source IDs and activity labels. Only OpenAI mode adds the three anonymous rule votes.

The [paper bridge](../apps/desktop/paper-bridge.ts) checks the server’s market snapshot and news receipts before and after the scan. It accepts no client-supplied price, position or fill. A hold or missing clearance blocks the ticket. Each [simulated fill](TERMINAL_UI.md#review-a-paper-order) still needs your explicit approval before the evidence expires.

Crypto and stocks share one local account under `~/.prismatik/paper`. To separate sessions, set `PRISMATIK_PAPER_STORE` to a dedicated, private, absolute local directory before launching the app or server. The filesystem must support hard links. Keep this directory outside the checkout. See [limits and recovery](TRADE_ASSISTANCE.md#account-and-recovery).

## Verification scope

The native Tauri crate compiles with its existing dependency lock. Local tests cover native library behavior, both Rust market workers, provider adapters and the Python relay. The [verification commands](../README.md#verify-changes) also include the web build and UI tests. Provider checks in the table above describe individual observations. They do not establish continuous availability, production reliability or coverage on every operating system.

The [desktop shell](../apps/desktop/src-tauri/src/lib.rs) keeps the legacy CoinGecko cassette, its demo meter and equity fixtures separate from live market evidence. The [ticker sketch](../apps/desktop/src-tauri/prototypes/ticker.rs) generates synthetic values. It has no active handlers. The [strategy and pipeline sketches](../apps/desktop/src-tauri/prototypes/commands.rs) and incompatible research fixture commands also remain outside the active IPC surface. The build no longer depends on an unavailable local `hftbacktest-derive` path.

The Windows x64 preview ships as an unsigned portable ZIP with the four connectors and runtime notices. Other platforms and installers require separate testing. The release does not include a production brokerage connection. The [source and build checklist](../RELEASE.md) distinguishes preview checks from broader Rust targets. The Windows preview passed the focused desktop checks and Rust library suite. Five experimental integration targets still fail to compile against their current APIs.

| Crate | Target |
| --- | --- |
| prismatik-strategy | `dod10_authoring_parity` |
| prismatik-backtest | `stub_manifest_verify` |
| prismatik-filings | `parser_conformance` |
| prismatik-indicator-core | `streaming_eq_batch` |
| prismatik-market-data | `phase_b_foundation` |

The retained filings tests refer to unimplemented parser functions. The separate fixture integrity checks only validate the synthetic inputs. The [synthetic market adapter examples](../crates/prismatik-market-data/cassettes/README.md) do not establish live provider support. The [desktop checks](../scripts/ci/desktop.yaml) are an inactive template. The broader [workspace workflow](../scripts/ci/workspace.yaml) is preserved as a reference. Its locked dependency audit also requires a separately reviewed imports cache.

## Recommended next experiments

The [terminal guide](TERMINAL_UI.md) covers local research files, the two cutoff modes and the limits of historical reconstruction. The inspector and Rust adapters operate independently.

| Area | Implemented | Proposed next test |
| --- | --- | --- |
| [FRED / ALFRED](https://fred.stlouisfed.org/docs/api/fred/series_observations.html) | Explicit daily vintages in Rust. Macro compares revisions in local files. | Reconcile one authorized vintage series with an append-only retrieval history. Require zero later revisions in earlier views. |
| [SEC EDGAR](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) | Local facts link to filing indexes. Rust keeps amendments separate and matches primary documents. | Connect both paths under an approved policy. Require a unique submission for every verified link and flag unresolved facts. |
| [ECB SDMX](https://data.ecb.europa.eu/help/api/data) | Local exports support revisions and withdrawals. | Compare incremental updates with full history for one series. Require identical results at every cutoff, including deletions. |
| [FDC3](https://fdc3.finos.org/docs/context/ref/Instrument) | Internal links carry market and symbol. Selection time is distinct from observation time. | Resolve instrument and venue to `AssetId` as of selection. Reject ambiguous matches and stale replies before testing opt-in [read-only channels](https://fdc3.finos.org/docs/api/spec). |

The owner endorsed lawful, append-only collection and point-in-time analysis. These proposals activate no feeds or external channels. Provider terms, storage rights, redistribution, licensing costs and regulatory decisions require human review.
