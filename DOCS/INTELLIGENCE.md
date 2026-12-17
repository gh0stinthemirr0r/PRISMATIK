# Intelligence center

Open [Home](http://127.0.0.1:1420/workspace) after following the [local setup](../README.md#run-locally). Build the [paper engine](TRADE_ASSISTANCE.md#start-and-review) for account checks, monitoring agents and trade review. Enable only sources you are authorized to use. This workspace has no broker connection.

## Start with a question

1. Pick a symbol in **Orbit** and star it for your [watchlist](TERMINAL_UI.md#explore-home). Its animated backdrop is artwork. Percentage changes come from observed quotes. **Price** shows up to 65 completed closes and uses UTC bar opens along the horizontal axis. Hover or use the arrow keys to inspect a close. The header price can differ from the last close because the ticker and bars are separate observations. **Galaxy** places the selected instrument at the center of a comparison with other observed markets.
2. Open **Agents**. Check the instruments and compare returns over 1, 5 and 20 bars. An arrow from the activity log opens today's scanner for that symbol. It always checks a fresh observation.
3. Open **Copilot → Local rules** and choose **Why?**. The answer uses current rule targets and your paper position. These are fixed calculations and question patterns. No local language model runs. Open **Inspect** on a signal for its calculation, evidence and current status. **OpenAI brief** requests an explanation of the current anonymous votes. Alerts and queue updates never request a model scan.
4. Open [Arena](TRADE_ASSISTANCE.md#strategy-arena) to compare independent shadow portfolios, [Risk](TRADE_ASSISTANCE.md#account-risk-controls) to set portfolio limits and **Performance** to review decisions already recorded.

In **Live shadow**, the Operator decisions section matches approved paper fills from the latest 50 receipts to prior, unexpired shadow observations for the same instrument, interval and completed bar. Compare direction only. The model label identifies decisions where OpenAI selected the rule. Both methods require the news check for new tickets. Missing evidence stays unmatched. Shadow portfolios simulate different fill times and sizes, so this comparison cannot isolate model performance.

## Web research

Use **Home → Copilot → Web research** for a one-time search about one of the 11 supported instruments. It works independently of the GDELT collector. It can supply a primary news input for [paper review](TRADE_ASSISTANCE.md#required-news-coverage) on either market.

1. Pick an instrument, [connect ChatGPT](OPENAI.md) in this tab and select an available model. Review **Exact search request**. The [fixed prompt](../apps/desktop/src/lib/webResearch.ts) names the instrument, symbol and market and asks about material developments over the past 24 hours in UTC.
2. Confirm sharing and select **Search & compare sources**. This uses your ChatGPT plan. Search providers may receive queries. The request excludes your quotes, holdings, balances and imported data. There is no automatic refresh.
3. Open the cited links and compare event dates, publication times and original announcements. The report shows when the desk received it. A publication today can concern an older event.
4. For a simulated trade, open the symbol’s paper desk in the same tab and wait for a fresh ticker observation after the report. Inspect the separate scan request. A successful scan still requires a valid ticket and your explicit approval.

### How to interpret a report

The [response reader](../apps/desktop/openai-news.ts) requires a completed search, a completed answer matching the streamed text and inline HTTPS citations. It rejects an answer without an actual search. A failed request adds no evidence. Check the receipt time if an earlier report remains visible.

| Label | What the desk checked |
| --- | --- |
| Routine coverage | The model reported routine activity, cited at least two distinct hostnames and supplied a recent publication date. The date must be today or yesterday in UTC. |
| Event risk | The model flagged a material development. A paper scan using this report can only return a hold. |
| Uncertain | The model reported uncertainty or a routine answer missed the hostname or date check. A paper scan using this report can only return a hold. |

The prompt asks for 24 hours of evidence. A calendar date cannot prove that each article falls inside that window. Different hostnames can repeat one story. The checks cannot establish editorial independence, factual accuracy, complete coverage or the absence of risk. Live OpenAI web search has not been verified for this release. Access depends on the connected session and model.

The report stays in tab memory. The [local bridge](../apps/desktop/paper-news.ts) associates the symbol, activity, observation time and digest with this tab and ChatGPT session. A report is eligible for up to ten minutes after receipt. Search summaries and citations stay out of the paper ledger and GDELT archive. A later report replaces the previous one for that symbol.

## What the agents monitor

The [watch rules](../apps/desktop/src/lib/agentWatch.ts) run locally on verified observations. They cannot trade, change a limit, contact an AI model, or enable a feed. Change the rules under **Agents** and select **Apply changes**. The next sweep starts a new comparison. Starred scope takes a copy of the current stars when you apply it. The exposure check covers the full account.

| Agent | Trigger |
| --- | --- |
| Opportunity | A fresh majority signal changes the current paper position and passes the scanner defaults and account limits. Records each symbol, side and completed bar once within the active configuration. |
| Volume | Completed volume reaches a multiple of the prior 20-bar mean. Starts at 2×. |
| Volatility | The latest high divided by low minus one reaches a multiple of the prior 20 such ranges' mean. Starts at 2×. |
| Trend | Returns over 1, 5 and 20 bars become all positive or all negative. A flat return breaks alignment. |
| Exposure | The verified ledger reports a new account-wide block on entries. |

Volume, volatility and trend log first observations matching a condition and subsequent transitions. They share a single selected interval. The three time horizons overlap. Volume and volatility are unadjusted for time of day. The activity list holds the last 80 findings with timestamps and evidence hashes in memory. The evidence records what the agent saw when it flagged an event. The current quote, portfolio or policy may since have changed.

**Alerts** requests browser permission on demand. If granted, active agents may display symbols and finding titles in operating system notifications while monitoring. Settings and findings are scoped to this workspace session. Changing the interval or enabled sources resets the activity list. **Pause** stops collection. Hidden tabs stop requesting data and discard their market snapshots.

## Coverage and evidence

The two existing read-only connectors support five Kraken USD pairs and six IEX instruments. Both use rate-limited REST snapshots. Each enabled source processes one symbol at a time and backs off on transient errors. Authentication and policy failures require a retry. A cross-market display combines observations from different instants.

- Home, Scanner, News, Arena and Risk use a shared sweep. **Follow markets** continues it on Markets, 3D View, Strategy and Performance in this tab. The individual Paper desk has an isolated quote and approval path. Leaving the workspace ends the monitoring session.
- **Market breadth** counts positive and negative moves from the respective UTC or IEX daily opens. Zero changes count toward coverage only. Different opening times affect comparisons.
- **Signal coverage** counts instruments with fresh, verified rule readings. The overview queue uses the standard majority policy and [scanner defaults](TRADE_ASSISTANCE.md#opportunity-scanner). Custom scanner filters and skipped ideas apply in Scanner only.
- **Galaxy** uses Pearson correlation on up to 64 matching one-bar returns. Returns across missing bars are omitted. The selected symbol is central. Peers are ordered clockwise by signed correlation. Positive and negative links use different colors. The label is the coefficient. A dash means fewer than 12 paired returns or no variation. Size reflects the latest completed volume relative to its prior 20-bar average, with a base size where unavailable. Select a node to center it. Drag or use the arrow controls to rotate.
- **Time machine** stores up to 90 completed requests in memory while monitoring. A replay uses the observed snapshots and last verified account available at that instant. Approval links open the current scanner. Replay has no model or order capability. Resetting the sweep clears the buffer.

## GDELT and Bitcoin

Open **Feeds → GDELT** to configure the [read-only context connector](TERMINAL_REVIEW.md#context-feeds). Enable both GDELT and Kraken after validation, then open [News → Bitcoin](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=news&study=gdelt). Keep a monitoring view visible. Home links the enabled GDELT tile to this study. Navigating to historical replay never reconstructs prior news availability.

The question is whether unusually high Bitcoin coverage changes the chance that BTC/USD moves **at least 0.5% in either direction over the following hour**. The fixed hypothesis concerns magnitude. It provides no direction, order size, price target or profit estimate. The 2× attention threshold, outcome threshold, horizon and minimum sample sizes are experimental settings chosen for this first study.

1. The local reader requests the [GDELT DOC 2.0 raw volume timeline](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) for Bitcoin over 24 hours. It treats timestamps as interval starts, waits 15 minutes for completion and uses the most recent completed count. No individual articles, titles or URLs cross into the desk. Raw data stays out of the observation store.
2. Divide the interval's matching articles by all monitored articles, then compare that fraction with the pooled fraction for up to 95 preceding contiguous intervals. A zero denominator or gap ends the baseline. Require at least eight prior intervals and ten prior matches. The study skips coverage more than one hour from the interval start or 20 minutes from ingestion. Coverage at least twice the baseline falls into the elevated group.
3. Start with the first fresh Kraken ticker observation strictly after receipt of eligible news. Use the first fresh observation from 60 through 61 minutes after entry to label the outcome. Missed windows are counted. A new trial cannot overlap an existing one or reuse its news interval. Kraken reports a last price without a trade timestamp. Times measure when the desk observed it. Trials describe gross price moves, with no fill assumptions.
4. After **20 resolved trials in each group**, freeze the next conditional probability and an all-windows comparison using (hits + 1) / (trials + 2). Compare their Brier scores only on subsequently resolved forecasts. Lower is better. Samples can still be correlated, unrepresentative or too small. Meeting the display threshold establishes no trading edge. A credible decision rule would need a longer point-in-time record, out-of-sample calibration, comparisons with price-only models, trading costs and adverse-period testing.

The [study](../apps/desktop/src/lib/newsStudy.ts) holds at most 256 resolved windows in this tab, separate from the strategy portfolios. Expanding an outcome shows the source and quote hashes. A failed source refresh stops new trials. A pending trial can still finish using the market sweep. Manually switching GDELT off, leaving the workspace or reloading clears the study. The [paper scan](#news-checks-for-paper-reviews) can use a current coverage label from the same feed. Trial outcomes and estimates stay out of ChatGPT, the opportunity queue and the paper ledger. A single connectivity check cannot establish predictive performance.

## US coverage and local replay

Open [News](http://127.0.0.1:1420/workspace?market=stocks&asset=SPY&interval=15&view=news&study=gdelt-us-stocks) in the sidebar or search for **US market news**. The same panel is available inside Strategy Arena. [Manage news feeds](http://127.0.0.1:1420/workspace/integrations?news=us) filters the directory to US topics. These are individually authorized GDELT queries, each limited to outlets based in the US by the [DOC API source-country filter](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/). This describes outlet location. An event can happen anywhere.

The ranking covers **seven selected topics**. Each row uses a fixed set of related terms. A match can count in more than one row. The denominator is the total monitored by GDELT, including non-US outlets. The ranking compares each topic's fraction with its own historical baseline, using only the same most recent eligible 15-minute interval. It measures changes in coverage. It cannot measure readership, social engagement, sentiment or all trending stories.

| Source ID | Match any of these phrases |
| --- | --- |
| `gdelt-us-stocks` | stock market, Dow Jones, Nasdaq Composite, stock futures |
| `gdelt-us-jobs` | jobs report, labor market, unemployment rate, jobless claims |
| `gdelt-us-prices` | inflation, consumer prices, cost of living, consumer price index |
| `gdelt-us-energy` | crude oil, oil prices, natural gas, gasoline prices |
| `gdelt-us-tech` | artificial intelligence, semiconductors, data centers, cybersecurity |
| `gdelt-us-trade` | tariffs, trade deal, trade war, import duties |
| `gdelt-us-weather` | severe weather, flash flood, winter storm, heat wave |

Each topic runs its own prospective test against SPY, using the same fixed outcome definition as the Bitcoin study. The price source is Alpaca IEX. The first trade must occur after receipt of the news. At the end of the hour both the trade and its observation must reach the outcome window. The test skips trades aged 45 seconds or more, periods outside the 2026–2028 US core-session calendar and entries without a full 61 minutes remaining. Holidays and early closes are included. SPY is a single market proxy. Tests on overlapping topics are correlated. Comparing many topics increases the risk of chance findings.

### Replay an authorized file

Choose a topic and expand **Test local history**. Choose the source of the normalized data before opening the file. GDELT, Finnhub and Alpha Vantage use the same normalized input shape. No raw article import, scraping or outbound request is involved. The separate Finnhub news feeds supply hourly counts without a monitored total, so they cannot supply this replay’s denominator. Alpha Vantage checks the AAPL quote only. Use only records you have permission to process and whose original retrieval times and denominators you know.

Supply one UTF-8 JSON array of up to 10,000 rows and 2 MiB, ordered by strictly increasing `observedAt` timestamps in UTC milliseconds. The file may mix the selected topic with its designated price series. Unknown or duplicate fields, other sources, future times and unordered observations reject the file.

| Row | Required fields |
| --- | --- |
| News | `source`, `observedAt`, `asOf` (start of a completed 15-minute UTC bin, YYYY-MM-DDTHH:mm:ssZ), `value` (matching articles) and `coverage` |
| Coverage object | `total` (all articles monitored in this bin), `priorHits`, `priorTotal`, `bins` (2–95 contiguous preceding intervals), `minutes` (15). Use one consistent universe. Exclude the current interval from the prior counts. |
| BTC | `source` equal to `kraken`, `observedAt`, `price` in USD |
| SPY | `source` equal to `alpaca-iex-spy`, `observedAt`, `price` in USD and `eventTime` in UTC milliseconds |

For GDELT, use the exact source ID above or `gdelt` for Bitcoin. For a different provider, use its prefix instead, for example `finnhub-us-stocks`, `alpha-vantage-us-jobs`, `finnhub-btc` or `alpha-vantage-btc`. The topic picker displays the expected source ID. Earlier rows are processed before later ones. The SHA-256 identifies the input bytes only. File contents, observation times, completeness and point-in-time accuracy remain unverified. Outcomes from a file never update the live study. Clear the replay to return to live data.

## Local news archive

Open [US markets](http://127.0.0.1:1420/workspace?market=stocks&asset=SPY&interval=15&view=news&study=gdelt-us-stocks) or [Bitcoin](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=news&study=gdelt). News and Feeds show the last request, successful batches, retries, expiry and archive integrity. A waiting or rate-limited session may contain zero observations. No placeholder prices or news are generated.

### Start, stop and resume

Build the [connectors](TERMINAL_REVIEW.md#run-the-local-desk) and use Python 3.10 or later. A one-time validation or the ordinary metadata-only policy does not authorize an aggregate archive. Review the [GDELT DOC service](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/), request limits and your rights to retain numerical aggregates. Only the authorized operator should issue a new grant. The launcher records this explicit decision for all eight fixed topics, for both volume and average language tone. There is no automatic renewal.

| Action from the repository root | Command |
| --- | --- |
| Inspect the current grant and scheduler | `python -I scripts/collect_news.py --status` |
| Check the heartbeat, backoff and next eligible attempt without contacting GDELT | `python -I -B scripts/collect_news.py --diagnose` |
| Start a new 24-hour grant after review | `python -I scripts/collect_news.py --approve-24h` |
| Resume an interrupted, unexpired session with its original deadline | `python -I scripts/collect_news.py --resume` |
| Stop a session, retaining its archive | `python -I scripts/collect_news.py --stop` |

The [scheduler](../scripts/collect_news.py) is a separate local process. Keep the host awake and the process running. A restart of the host requires a manual resume. Closing the browser, muting a topic or restarting the web server does not stop it. Use **Collector controls and evidence → Stop collection → End collection** in the app or the stop command. An in-flight request can finish. The offline environment flag blocks a new collector. Stop an existing process separately before taking the desk offline.

- One process holds the archive lock. The scheduler rotates through eight volume queries and eight tone queries, in order, using one request at a time. A success waits 70 seconds before another request. Every successful volume or tone request examines the prior 24 hours. This permits gap recovery without assigning earlier receipt times. A full cycle takes at least 18 minutes 40 seconds, plus response times.
- After HTTP 429, the first pause is five minutes, then ten, twenty, forty and up to sixty minutes. Temporary network failures start at two minutes. Invalid data starts at three minutes. A longer valid Retry-After takes precedence for the grant. Denials and authorization failures stop collection. The next allowed time is stored before requests and updated after each result. No proxy rotation or automatic fallback to other providers occurs. [GDELT explains the reason for throttling and alternatives for higher volumes](https://blog.gdeltproject.org/ukraine-api-rate-limiting-web-ngrams-3-0/). Other datasets need their own scope and rights review.
- While a collector is authorized, the desktop reads the verified local archive instead of issuing additional GDELT probes. The workspace refreshes its view every 20 seconds while visible. A topic switch appears only when a recent, covered count is available. It controls the display and live study for this workspace. Archive history remains accessible when quotes are unavailable. The collection grant provides no permissions for stocks, crypto quotes or orders.

### If coverage is missing

Run `--diagnose` before retrying. **rate_limited** means the next attempt must wait. **heartbeat_stale** means the last scheduler update is at least 65 seconds old. Verify whether the original process is still running before using `--resume`. **no_time_left_for_retry** means the next allowed request would run too close to the grant deadline. The diagnostic reports any continuing reservation for direct checks. It cannot extend a grant or restart collection.

A delayed timeline can still contribute recent, well-formed intervals. The reader excludes intervals beyond the archive window and preserves original timestamps and gaps. A successful batch does not establish that the latest interval has enough observations for a paper review. For separate, symbol-specific research, use [Web research](#web-research).

### Inspect evidence and revisions

The Rust application checks the exact source policy and a separate aggregate grant. Each successful batch contains the fixed source ID, observation time, response digest and up to 96 completed interval starts with numeric counts and monitored totals, or tone. All files stay below `~/.prismatik/news` outside the checkout. The evidence directory contains the ordinary metadata-only observations. The separate [archive](../crates/prismatik-application/src/bin/context_desk/history.rs) in `batches` uses numbered, append-only files, a BLAKE3 hash chain and a Merkle root. The reader rejects altered digests, missing intermediate records, malformed bins or backwards timestamps. Keep a trusted checkpoint elsewhere if you need to detect wholesale replacement or tail truncation. There is no external signing service.

The browser receives the most recent 512 verified batches. The ledger can hold 100,000 batches before requiring a reviewed migration. **Known by** moves the inspection cutoff between actual retrievals. Earlier values survive later revisions. Each chart shows up to 96 available intervals, with breaks when coverage is missing. A gap is unknown. An interval with a positive monitored total and zero matches is an observed absence. Volume momentum is the difference in pooled coverage share between the last two complete, contiguous one-hour windows, in basis points. Language tone is matched only when the topic, interval and positive count agree. It is a measure of wording and can differ from investor sentiment.

### Cross-market reactions

Filter by elevated or ordinary coverage, rising or falling coverage share, or positive or negative tone. Only the latest eligible bin in each retrieved count batch can introduce a new reaction event. Its first eligible state is frozen. For a tone-conditioned event, the comparison clock starts after both measures have arrived. A later revision cannot enter the earlier event. Inputs over an hour from the start of their interval are excluded from this study.

Compare the first full 15, 60 or 240 minutes of price movement after receipt with a disjoint earlier window where available. Windows use complete bars, preserve gaps and exclude overlapping samples. The first eligible bar starts strictly after the observation. US trades are limited to verified core sessions. A four-hour window cannot fit on both sides of one event in a regular US session. Matching windows use BTC as the crypto benchmark and SPY as the US benchmark. Mean differences are percentage points. The panel reports sample counts, skips and individual evidence. Small, correlated and selectively available observations cannot establish causation, tradable lead time or forecast skill.

For longer histories, select authorized local price files in **Cross-market reactions**. Select all symbols together, including benchmark files. Local data replaces the market sweep in this panel only. Each UTF-8 JSON file holds one symbol, at most 2 MiB and 10,000 rows. Use an array of objects with exactly `symbol`, `time`, `observedAt`, `open` and `close`. Prices are positive unadjusted USD. The UTC millisecond start time must align to a 15-minute interval from 2026 onward. Both times increase strictly, with original receipt at or after the bar close. Never substitute a publication timestamp for an unknown receipt time.

The 11 watchlist instruments can be compared with the [11 Select Sector ETFs](https://www.ssga.com/us/en/individual/capabilities/equities/sector-investing/select-sector-etfs) using up to 22 files. Sector ETFs XLC, XLY, XLP, XLE, XLF, XLV, XLI, XLB, XLRE, XLK and XLU are file-only. The comparison also accepts a local news replay. File hashes identify supplied bytes and cannot authenticate their contents. No price history is retained under the background news grant.

## Compare sources

Open [US source comparison](http://127.0.0.1:1420/workspace?market=stocks&asset=SPY&interval=15&view=news&study=gdelt-us-stocks&panel=sources) or [Bitcoin source comparison](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=news&study=gdelt&panel=sources). The centered search field opens all commands, including both comparisons. Use Ctrl K or ⌘ K, then arrow keys and Enter. Escape restores focus.

Select a source card to change which observations start the price windows. **Feed** opens its independent [setup](TERMINAL_REVIEW.md#context-feeds). Each live source needs its own reviewed policy. A successful check still requires an explicit switch for workspace updates. The separate GDELT archive uses its own time-limited authorization.

| Source | When it contributes an event | Limits |
| --- | --- | --- |
| GDELT | First eligible positive 15-minute count in the selected topic | Requires the complete baseline described above. Only the latest interval in a retrieval can start a comparison. |
| Finnhub | Positive number of distinct items in the last complete UTC hour on the returned page | General market category for stocks or crypto category for Bitcoin. Neither is specific to the selected symbol. Incomplete hour boundaries reject the check. |
| BLS | A new CPI-U reference month following a check within 12 hours | The first reading sets a baseline. The index level is unadjusted. It cannot measure an inflation surprise. |
| SEC | A new Apple 8-K filing day following a check within two hours, less than 48 hours from the UTC date boundary | US topics only. This covers one issuer. A daily count cannot identify an intraday publication instant. |

The comparison looks back 60 minutes from each starting receipt, excluding simultaneous or later receipts. It uses the last eligible observation per other provider. Multiple sources means other activity was observed. A single source requires a covered zero on another feed and no observed activity on the remaining feeds. Missing comparisons stay unknown. A revision invalidates that comparison for later events. It cannot change a previously observed event. Coincidence cannot establish that two sources covered the same story.

**Known by** restricts both receipts and eligible price bars. The original observation clock controls release timing, never the news interval, filing day or CPI reference month. Workspace checks use the most recent 1,024 in-memory receipts. Switching a source off clears its in-memory receipts. The separate archive remains accessible. A running market sweep keeps up to 2,048 first-observed completed bars per symbol in this workspace for source comparison. Price revisions cannot replace their original values. A fresh validated sweep is still required. Restarting the sweep clears the price buffer. No additional quote or news history is written to disk.

### Local multi-source replay

Choose **Import observations**. Use one authorized UTF-8 JSON array of at most 10,000 rows and 2 MiB. The only fields are `source`, `observedAt` (strictly increasing UTC milliseconds), `asOf`, and numeric `value`. GDELT also requires the [coverage object](#replay-an-authorized-file). The card lists each source ID. GDELT times follow the existing quarter-hour convention. For `finnhub-news` and `finnhub-crypto`, use the previous full UTC hour’s start as YYYY-MM-DDTHH:00:00Z and an integer item count. Use the first of the CPI month as YYYY-MM-01 with an index level for `bls-cpi`. Use YYYY-MM-DD and the positive filing count for `sec-filings`. The file replaces workspace receipts. Load [local price files](#cross-market-reactions) separately. These files stay in this tab. Their hashes identify the bytes, with no verification of the supplied historical times or entitlements.

### Historical reliability

Use the reaction matrix to choose the symbol and 15, 60 or 240 minutes. The [reliability test](../apps/desktop/src/lib/newsReliability.ts) compares the frequency of absolute moves of at least 0.5% conditional on other feed activity against two baselines, the unconditional frequency and frequency conditional on a prior move of that size. It requires a matched pre-event window already received by the event, a known comparison and a complete later outcome. Only strictly earlier resolutions can inform each test. Training expands over time. Each of the two activity groups and two prior-price groups needs 20 resolved observations. Display requires 20 subsequent tests in the chosen sample. The rate uses (hits + 1) / (cases + 2). Lower mean squared probability error (Brier score) is better. The Wilson interval only describes observed frequency. Dependence, selection, shared reporting, short histories and testing many alternatives limit interpretation.

The reliability study remains exploratory. Imported files, study scores and predictions have no route to the model, strategy vote, position sizing, risk checks or order engine.

### News checks for paper reviews

**Paper** and **Scanner** require a [fresh OpenAI news scan](TRADE_ASSISTANCE.md#required-news-coverage) for every proposed entry and exit. The server checks eligible enabled feeds and any current web report for the selected symbol against the ticker observation time. Imported history cannot satisfy this requirement.

After you inspect the request and confirm permission, **Scan news & review** on Paper or **Scan news** on one Scanner candidate sends the source IDs and activity labels. OpenAI mode also includes three anonymous rule votes. Elevated coverage, a new release period, web event risk or web uncertainty requires a hold. Clearance applies only to the supplied evidence and cannot approve a ticket.

## Risk and sizing

The overview and Risk view mark open positions using the most recent verified watchlist per venue. IEX uses last-trade time, Kraken uses observation time. Marks expire after 45 seconds. Missing marks withhold total equity, gross exposure, open P&L and stress values. Open P&L subtracts recorded entry cost including fees and excludes hypothetical selling costs.

**Stress terrain** varies crypto and equity marks independently between −20% and +20%. Hover the surface to inspect a scenario. The sliders provide the same calculations. Prices move simultaneously and linearly within each group. There is no distribution or likelihood attached to any scenario.

**Exit planner** uses either a percentage of the current mark or a multiple of simple 14-bar average true range. The latter needs 15 recent completed bars including the prior close. The trailing reference is the greater of the current mark and the last 20 completed closes. The displayed entry budget divides the chosen dollar loss by the distance fraction, capped by simulated cash and the account entry ceiling. These planning levels place no orders, guarantee no loss ceiling and do not account for slippage, lot sizes, gaps or all entry restrictions. Paper approval checks apply separately.

## Customize and investigate

Choose **Layout** to reorder panels, change the desktop column split or open an individual panel in a new tab. Linked windows exchange selected symbols only through the same origin. Each window has its own feed requests, session history and account authorization. Browser background throttling and provider request limits can affect additional windows. Reset restores the initial layout.

Local copilot questions use keyword matching for signals, risk, volatility-related volume, correlation, source age and breadth. The words stay in your tab. **OpenAI** offers an explicit [anonymous vote brief](OPENAI.md#copilot-briefs). **Research** links to the strategy lab and [observed research corpus](TRADE_ASSISTANCE.md#local-research-corpus). Imported research is isolated from trading decisions.

## What remains separate

A persistent streaming service, scheduled model calls, article archives, broker routing and automated execution are outside this local release. Operator grants, aggregate observations, market policies and personal credentials are excluded from the source distribution.
