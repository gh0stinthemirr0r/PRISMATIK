# Supervised paper trading

The paper desk simulates a USD account on this computer. Market feeds are read-only. No order reaches Kraken, Alpaca paper trading, a live broker or the [legacy server](../legacy-v0.1/README.md). This is a research exercise. A selected rule provides no personal investment advice or forecast.

## Start and review

[Build the connectors and paper engine](TERMINAL_REVIEW.md#run-the-local-desk). Enable an authorized price feed and obtain [matching news coverage](#required-news-coverage) through a feed or a cited web search. Choose **Paper** on the rail or [open the desk](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=5&view=paper).

**Every entry and exit requires an OpenAI news scan**, including reviews from Scanner. [Connect ChatGPT](OPENAI.md#paper-review) in the same tab and choose a model. Open **Exact OpenAI request**, verify that you have permission to share the displayed inputs and check the consent box for this scan. Select **Scan news & review** on Paper. Each request uses your ChatGPT plan.

| Mode | What happens when you request a review |
| --- | --- |
| Defined rules | Choose SMA trend, breakout, mean reversion or the two-of-three majority. The local rule sets direction. OpenAI receives source IDs and activity labels for the required news check. |
| OpenAI | The same request also includes three anonymous `long` or `flat` votes. On clearance the model selects one rule or the majority. An abstention returns a hold. |

Both modes use the [same rule calculation](../apps/desktop/src/lib/paperSignal.ts). It requires 21 consecutive completed bars and starts from the simulated position. A flat-to-long change proposes a purchase. A long-to-flat change proposes a full sale. An unchanged state, model abstention or invalid response yields no ticket. The [historical comparison](TERMINAL_UI.md#compare-historical-strategies) is separate and never writes to this account.

Local code determines all order fields. [Review the ticket](TERMINAL_UI.md#review-a-paper-order) and explicitly choose **Approve paper buy**, **Approve paper sell** or **Decline**. A preview leaves balances unchanged. Approval applies only to that one ticket in the originating tab.

### Required news coverage

Each review needs at least one primary news source. Choose a feed from the table or use **Home → Copilot → Web research** for any of the 11 instruments.

| Instrument | Primary feeds available through [Feeds](TERMINAL_REVIEW.md#context-feeds) |
| --- | --- |
| BTC | GDELT Bitcoin (`gdelt`) or Finnhub crypto (`finnhub-crypto`) |
| ETH, SOL, LINK, AVAX | Finnhub crypto (`finnhub-crypto`) |
| AAPL, MSFT, NVDA, TSLA, SPY, QQQ | GDELT US stock market (`gdelt-us-stocks`) or Finnhub market news (`finnhub-news`) |

#### Using a search as primary coverage

Choose **Research [symbol] on the web** from the news check or [open Web research](INTELLIGENCE.md#web-research). Inspect the search prompt, confirm sharing and request the report. This request names the instrument and market. Search providers may receive queries. Verify the citations and publication dates. Live search availability remains unverified.

The latest report for the selected symbol joins the evidence automatically for up to **ten minutes** in the same tab and ChatGPT session. Wait for a ticker observation at or after the report’s receipt time. Open **Read the cited research** to revisit it. A report for AAPL cannot cover another stock. Changing market or instrument does not transfer that coverage.

**Search and scan are separate requests.** The search collects cited evidence. The subsequent scan receives the `openai-web` activity label and any applicable feed labels. It requires its own permission. Both requests use your ChatGPT plan. A routine report cannot override a warning from another source. Local rules and an OpenAI brief in Copilot cannot substitute for the scan.

#### Coverage and freshness checks

The [news check](../apps/desktop/src/lib/newsGate.ts) includes other enabled US GDELT topics for equities, BLS CPI for either market and SEC filings for AAPL only. These supplements cannot satisfy the minimum alone. The [server](../apps/desktop/paper-news.ts) independently verifies the tab’s observations. Imported files and replay results cannot qualify.

News must have arrived by the ticker observation. If a newer reading arrives, wait for the next quote. Missing, incomplete or stale enabled market news can block a scan even when a current web report is available. Check the affected source under **Feeds** before requesting another review.

- Finnhub readings expire 15 minutes after receipt. CPI and filing supplements drop out after 20 minutes.
- GDELT needs at least eight preceding intervals with ten matches in total. Readings expire 20 minutes after receipt or one hour from the interval start, whichever comes first.
- When the [GDELT collector](INTELLIGENCE.md#local-news-archive) supplies the reading, it must come from the current grant. Clearance also ends at grant expiry or 65 seconds after the recorded heartbeat, whichever comes first.

Source IDs can reveal a market or issuer. The scan excludes the web summary, citations, article text, prices, balances, holdings and imported history. GDELT coverage at least twice the baseline share, a newer CPI month or filing day, or a web report marked **Event risk** or **Uncertain** forces a hold. Insufficient context, a failed scan or an invalid response also prevents a ticket. A clear result covers only the supplied labels and cannot establish that a trade is safe.

### Which bars count

The [rule monitor](../apps/desktop/src/lib/strategy.ts) requires the latest completed bar to be less than one interval old. It always excludes Kraken’s provisional tail. An IEX bar must have finished by the first observation of the snapshot. If it closes during retrieval, wait for another snapshot.

Crypto requires exactly one interval between starts. For stocks, the [session check](../apps/desktop/src/lib/stockSessions.ts) uses the [NYSE 2026–2028 calendar](https://www.nyse.com/trade/hours-calendars) as a reference for regular hours. It follows New York time, including daylight saving, weekends, listed holidays and 13:00 early closes. Regular hours are 09:30–16:00.

An overnight break counts as continuous only between adjacent trading dates on the same bar grid. The earlier bucket must reach or follow the close and the next must start at or before the open. A 09:00 hourly bucket spans the open. Starting at 10:00 loses core trading time. [Alpaca bars can include extended hours](https://docs.alpaca.markets/us/docs/real-time-stock-pricing-data). Those observations stay in the series. Missing intraday bars, including gaps outside regular hours, skipped sessions and breaks outside calendar coverage restart the 21-bar count. No bars are invented. A schedule cannot verify venue availability, unexpected halts or the completeness of extended hours.

## When a review expires

The [bridge](../apps/desktop/paper-bridge.ts) uses the last validated server snapshot. The quote must be at least as recent as the completed bar. For Kraken, quote time means observation time because the ticker lacks a trade timestamp. For IEX, it means the last trade time. A fresh retrieval can still contain an old trade.

Approval closes at the earliest of the next bar boundary, news expiry, 45 seconds after the ticker observation or 45 seconds after the IEX trade. Time spent scanning counts against this window. Changes to the ChatGPT session, enabled news feeds, reviewed evidence, symbol, interval, completed bar, rule reading, action or account revision invalidate the review. A price move **greater than 0.5%** from the preview in either direction also invalidates it. Inside that tolerance the simulator uses the reviewed price. Request a fresh scan after any invalidation.

## Account and recovery

- One account starts with **$100,000 of simulated cash** shared across instruments, markets and tabs using the same store. Each entry budget must be positive, fit available cash and stay within **$10,000 including fees**. Only one long position per instrument is supported. Stocks and ETFs use whole shares. Crypto quantities have up to eight decimal places.
- The [local engine](../crates/prismatik-application/src/bin/paper_desk.rs) assumes an immediate full fill with **5 basis points of adverse slippage and a 5 basis point fee per side**. It rounds fees and purchase amounts up to cents and sale proceeds down. It omits market depth, partial fills and queueing. Results cannot establish an executable price.
- The [ledger](../crates/prismatik-application/src/bin/paper_desk/store.rs) appends receipts for decisions and reconstructs balances from them. History shows the latest 50 receipts. The default location is `~/.prismatik/paper`. Set `PRISMATIK_PAPER_STORE` before launch to use a different private, absolute local directory with hard-link support. Protect the parent directory on Windows. Local hashes can detect inconsistent records but cannot prove that the entire directory has never been replaced.
- New receipts include the [news review](../crates/prismatik-application/src/bin/paper_desk/news.rs) with the scan model, verdict, coded reason, observation and review times, expiry, source IDs and digests. A web report appears as `openai-web`. Its digest cannot recover the text or citations. Historical receipts without review metadata remain readable.
- If a request times out or the outcome is unknown, refresh the account and reconcile recent receipts before trying again. On an integrity error, preserve the directory for investigation. Never edit balances or delete receipts to force a retry.

## Account risk controls

Open [Risk](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=risk) to set limits across every instrument and tab sharing this ledger. **Pause entries** blocks new paper purchases immediately after saving. **Lift pause** leaves all other limits active. Existing holdings stay open. Full exits still require a valid review and approval.

| Account setting | Initial limit | What blocks an entry |
| --- | --- | --- |
| Entry budget cap | $10,000 | The proposed budget exceeds the cap or available cash. |
| Open cost cap | $110,000 | Open cost including entry fees plus the full proposed budget exceeds the cap. |
| Position limit | 11 | The account already holds this many instruments. |
| Daily loss | Off | Net realized P&L on completed exits since 00:00 UTC reaches the configured loss. |
| Drawdown | Off | The decline from the lifetime peak of realized P&L, starting at zero, reaches the configured amount. |

The first three defaults are also the maximum settings. Dollar caps start at $0.01 and the position limit starts at one. Loss and drawdown each accept up to $100,000, with zero disabling the check. Both use realized results after fees. Unrealized marks, stress scenarios and exit planner levels cannot trigger these controls or place stops.

**Save limits** records a changed policy in the [local ledger](../crates/prismatik-application/src/bin/paper_desk/risk.rs), including when feeds are offline. This changes the ledger root, invalidates pending reviews across tabs and preserves the realized peak. Policy changes do not count as trades. If another tab updates the account, compare the active limits with your draft before saving. On an uncertain save, use **Refresh** to check which limits took effect.

## Opportunity scanner

[Open the scanner](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=scanner) after building the connectors and the paper engine. The [shared monitor](../apps/desktop/src/lib/monitor.svelte.ts) runs in the Intelligence center, Scanner, Arena and Risk while the tab is visible. **Follow markets** in the Intelligence center extends the sweep to market, strategy and performance views. The single-instrument paper desk uses its own snapshot. Pausing the sweep, hiding the tab or switching intervals clears current observations. Pausing collection and pausing account entries are separate controls.

A sweep checks five Kraken spot pairs and four US stocks plus two ETFs on Alpaca IEX when both sources are enabled. Each source permits one snapshot at a time, waits 2.5 seconds after success and backs off after temporary errors. Authentication and policy errors stop the affected source until restart. Symbol age measures time since ticker observation. An IEX trade can be older.

[Queue ranking](../apps/desktop/src/lib/scanner.ts) favors exits, then the number of agreeing rules, then alphabetical symbol order. This describes rule agreement only. The scanner does not estimate expected profit or the probability of a successful trade. Only a fresh signal that changes the current position can enter the queue.

| Scanner control | Initial setting | Enforcement |
| --- | --- | --- |
| Entry budget | $1,000 | Up to $10,000 including the fee. The budget must fit available cash and at least one tradable unit. |
| Maximum open cost | $25,000 | Compares the cost of all open paper positions plus the full new entry budget with the ceiling. The upper setting is $100,000. |
| Maximum positions | 5 | Counts all positions in the shared account across markets. The upper setting is 11. |
| Minimum votes | 2 of 3 | Choose one or two. Purchases count long votes and exits count flat votes. The selected rule must also call for the change. **Majority vote** always requires two. |

A two-vote entry requires trend plus either breakout or mean reversion. A close above the prior 20 highs cannot also fall below the lower reversion band. On exit, a close below the prior 10 lows but at or above the 20-bar mean forces the five-bar mean above the 20-bar mean, so trend stays long. Three-way agreement on a position change is therefore impossible. Legacy requests for three votes are blocked.

Scanner limits apply to scanner tickets in addition to saved account limits. The stricter entry cap wins. A full exit still needs enough votes. The bridge recalculates the signal, binds the review to its symbol and ledger root, and checks newer watchlist observations for price changes. The Rust engine independently checks entry limits and the recorded vote count against the minimum. The [receipt](../crates/prismatik-application/src/bin/paper_desk.rs) retains the scanner limits and vote count. The queue never reserves funds or executes automatically.

Queue updates never call OpenAI. To review one candidate in either mode, inspect its **Exact OpenAI request**, confirm permission and select **Scan news**. The [same news requirements](#required-news-coverage) apply to purchases and exits. A change in the ledger or a stale observation requires a fresh review. A timeout with uncertain outcome stops further reviews until you reconcile the account.

## Strategy arena

[Arena](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=arena) compares [eight fixed rules](../apps/desktop/src/lib/strategyArena.ts) with buy and hold. They cover SMA trend, breakout, mean reversion, price momentum, RSI rebound, volume surge, majority and regime switching. These simulations never submit orders or change the paper account.

Each portfolio starts with $1,000 per instrument. Each instrument invests its own balance fractionally or holds cash. Unused allocations stay in cash. The default cost is 10 basis points per side on that balance. Applying a different live cost starts a new session.

- **Live shadow** advances during shared monitoring. It needs 21 consecutive completed bars, a positive-volume signal bar and a post-close Kraken ticker observation or IEX trade less than 45 seconds old. At the next consecutive eligible close with volume, it marks the existing holding before applying the queued change. A pause, missing bar, stale observation or lost feed cancels pending changes. Holdings retain their last marks until repriced, with gap P&L shown separately.
- **Historical replay** reconstructs one symbol from its current validated history. It assumes each signal was available at the bar close. Actual historical observation times are unknown. Arena uses next-close pricing and leaves open positions marked.

Regime attribution divides the net price change across 20 intervals by the sum of their absolute price changes. A score of at least one-third is rising, at most negative one-third is falling, and the rest is range. Regime switching uses trend, cash and mean reversion respectively.

The closed-trade table gives each completed round trip in the selected scope equal weight after both charges. **Expectancy** averages net dollars, including flat outcomes. **Mean / SD** divides average net percentage return by sample standard deviation. It requires at least five exits and measurable variation. The ratio is unannualized. Overlapping trades can make small samples particularly misleading.

The display keeps up to 360 portfolio marks and 12 recent fills per strategy. Live totals remain in memory until reset, interval change or page reload. Returns omit liquidity constraints, dividends, interest and taxes.

## Paper performance

Open [Performance](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=15&view=performance) from Paper. Rebuild the local engine after upgrading. The read-only command replays every receipt, checks the audit chain and returns the account and compact decision records at the same ledger root. The [bridge](../apps/desktop/paper-bridge.ts) checks balances, positions and the recent history against that projection. Inconsistent results are withheld. This works offline and sends no performance data to the model.

The [analysis](../apps/desktop/src/lib/paperPerformance.ts) pairs each entry with its full exit by symbol in ledger order before filtering. All instruments and all time are selected initially. Seven and thirty days mean rolling periods ending at the last refresh. Trades use the exit date, declines use the decision date. Source cards count individual receipts in that period. The model grouping identifies who selected the rule. A news scan alone leaves the trade under **Defined rules**. A hold, a wait signal or a dismissed preview produces no receipt.

| Measure | Interpretation |
| --- | --- |
| Net P&L | Sale proceeds after fees less entry cost including fees. Slippage is already in the simulated fill prices. Open positions are excluded. |
| Attribution | A round trip belongs to its entry method, rule and model. A mixed exit changed at least one of them. Results reflect the operator's selections, sizing, market exposure and timing. They cannot establish which method would win on identical opportunities. |
| Win rate and mean return | Positive outcomes divided by all closed trades, and the arithmetic mean of net P&L divided by entry cost for each trade. A flat trade counts in the denominator. |
| Realized drawdown | Largest decline from the running high of cumulative realized P&L in the selected window, starting at zero. The chart shows the negative dollar gap to that peak at each close. Interim losses on open positions are outside this measure. |
| Mean / SD | Mean trade return divided by its sample standard deviation. No annualization or risk-free adjustment. Hidden for fewer than five closes or zero variation. Small or correlated samples can be misleading. |

### Declined tickets

An eligible decline records the original simulated preview price after slippage, leaving fill amounts, fees and cash unchanged. A price on that preview may have changed by the time of decline. Prior records remain untouched. Missing preview prices appear as unavailable.

The comparison uses the next filled ticket for the same symbol and side, even if the method or quantity differs. A buy compares the later price minus the preview. A sell reverses that difference. Both divide by the preview price. A positive timing gap means the earlier preview had a better per-unit price before fees. Without a strictly later timestamp on the next matching fill, the comparison remains unresolved. Several declines can share one later fill. Counts describe comparisons only and the gaps do not add up to a missed profit.

### Historical replay

The separate [rule comparison](TERMINAL_UI.md#compare-historical-strategies) applies a simplified 10 basis points per side, uses next-open execution and closes remaining positions at the end. It excludes the newest bar and needs at least 64 other bars with 10 eligible test bars. Seven days of hourly IEX data often support the rule monitor but fall short here. Try 15 minutes for a longer sample in bars. Held positions carry through scheduled closures. Unexplained gaps reset the simulation and omit the missing return. No model is called. Replay results stay outside the ledger and paper metrics.

## Local research corpus

In **Macro** or **Filings**, choose **Observed corpus** and **Add JSON files**. Use authorized [normalized exports](TERMINAL_UI.md#inspect-a-local-export) for the selected view with `observedAt` on every row. Each batch succeeds or fails as a unit. Files are limited to 2 MiB and 5,000 rows each, with 16 files and 20,000 rows per session. **Inspect file** keeps single-file observation and publication-date reconstruction separate.

The [corpus](../apps/desktop/src/lib/researchCorpus.ts) adds files in memory until **Clear corpus** or leaving the view. SHA-256 detects identical bytes but cannot authenticate a source. The UTC cutoff filters observations before checking contradictions. Repeated releases count once at first sighting. Older versions that arrive late appear as backfills. Conflicting releases or inconsistent SEC accession dates exclude the affected fact group from counts. Expand the audit to inspect both records and hashes.

Across 30, 90 or 360 days, attention counts first sightings, revisions count changes in reported value and diffusion counts source labels or issuer CIKs. Silence measures elapsed time since the last matching first sighting. These are descriptions of imported coverage. A quiet interval can reflect missing exports, and source breadth cannot establish public awareness or information transfer. No files are uploaded or added to the provider store.

## Limits beyond the simulator

| Component | Current limit |
| --- | --- |
| [Strategy](../crates/prismatik-strategy/src/trait_def.rs) | Rust callbacks can express order intents. The [runtime](../crates/prismatik-strategy/src/runtime.rs) is a context holder. The browser calculation runs independently. |
| [Risk](../crates/prismatik-risk/src/lib.rs) | The policy orders checks supplied by the caller. An empty list can pass for a nonempty asset ID. Public fields allow construction of an approved intent outside the policy. |
| [Execution](../crates/prismatik-execution/src/lib.rs) | The gateway defines accepted, rejected and unknown outcomes. Its [paper adapter](../crates/prismatik-execution/src/adapters/paper.rs) is separate from the local ledger. The [Alpaca broker](../crates/prismatik-execution/src/adapters/alpaca.rs) returns `NotConnected`. |
| [AI router](../crates/prismatik-ai-router/src/lib.rs) | The Rust router remains separate from the [working TypeScript connector](../apps/desktop/openai-bridge.ts). LM Studio replays fixtures. OpenAI and Anthropic return stubs in Rust. The [tool contracts](../crates/prismatik-ai-tools/src/lib.rs) define read-only access and evidence scopes. |

Any external paper gateway would need independently validated risk checks, isolated credentials, broker reconciliation and recovery from ambiguous outcomes. Live execution would require separate approval, verified per-order authority, revocation and emergency halt testing. The local simulator grants none of those permissions.
