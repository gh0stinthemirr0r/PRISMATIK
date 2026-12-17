# Using the PRISMATIK terminal

**Home** opens the [intelligence center](INTELLIGENCE.md). Choose **Agents** to change monitoring conditions. **Arena** compares independent simulations. **Risk** manages account-wide limits, exposure, stress scenarios and exit planning.

## Explore Home

The [11 core instruments](../apps/desktop/src/lib/markets.ts) support the market desk, bars, strategy comparisons, Scanner and paper reviews. Kraken covers BTC, ETH, SOL, LINK and AVAX in USD. Alpaca IEX covers AAPL, MSFT, NVDA, TSLA, SPY and QQQ. Select a symbol and use the star beside its name to add it to **Favorites**. Filter Home by **All**, **Crypto**, **US stocks** or **Starred**. In the market desk’s watchlist, choose **Saved** to see starred instruments for that market. A star never activates a feed. Use **Lists** to follow additional quotes.

| Home view | What to look for |
| --- | --- |
| **Orbit** | Pick a symbol from the ring. Percentage changes appear when fresh quotes arrive. The animated background is artwork and simulates no market activity. |
| **Price** | Completed closes for the selected symbol. Hover or use the arrow keys to inspect a point. |
| **Galaxy** | Select a symbol to center it. The surrounding instruments are ordered by correlation where enough matching returns exist. Size reflects relative volume. Drag to rotate. Spatial distance does not measure risk. |

### Choose a Copilot mode

Select a tab in **Copilot** or choose **Research** beside the focused instrument to open its search controls. During replay, only **Local rules** is available.

- **Local rules** matches supported questions to calculations on this computer. Try **Why?** or **Volume** with a connected feed. No local language model is involved.
- **OpenAI brief** asks a connected model to explain anonymous rule votes. A brief supplies no paper clearance.
- **Web research** searches for recent developments about one supported symbol. Pick the instrument, connect ChatGPT, expand **Exact search request**, confirm sharing and choose **Search & compare sources**. The instrument and search prompt go to OpenAI. Search providers may receive queries and ChatGPT plan usage applies.

Open the links in the [cited report](INTELLIGENCE.md#web-research) to check what happened and when. It can supply primary news coverage for the same symbol for up to ten minutes in the same tab and session. **Event risk** and **Uncertain** require a hold. Live search availability remains unverified.

## Build a watchlist

Select **Watchlists** on Home, **Lists** on the rail or search for **Watchlists** with Ctrl+K or ⌘ K. You can save [20 lists of up to 200 instruments each](../apps/desktop/src/lib/watchlists.ts), including **Favorites**. A list can mix crypto and US equities.

1. Select **New list**, give it a unique name and choose **Create list**. Rename or delete your own lists from the icons beside the name. **Favorites** always stays available and shares stars with Home for core symbols.
2. In **Discover**, search the local names and symbols. Select **Add** beside a match. To discover other instruments, first [authorize and enable the matching feed](TERMINAL_REVIEW.md#market-permissions).
3. For crypto, choose **Load USD pairs** and search the validated Kraken directory. Use **BTC** for Bitcoin and **DOGE** for Dogecoin. For stocks, enter an exact ticker such as `AMD` or `BRK.B` and choose **Check US ticker**. This checks one Alpaca IEX snapshot. A missing or old trade can leave a result unavailable. There is no full US listing directory.
4. Choose **Subscribe** on the active list. The [quote reader](../apps/desktop/src/lib/watchLive.ts) polls enabled markets in separate batches of up to 20 symbols while the view is visible. Rows can update at different times. Expand one for timestamps and source details. Use **Pause updates** to stop polling. Switching lists ends the subscription. Hiding the view pauses it.

Local storage keeps names, symbols and the subscribed list ID. Return to **Lists** with the same nonempty list selected to resume updates. If no matching feed is enabled, the list waits for one. Pausing, changing lists or removing the last item clears that preference. If storage is unavailable, the page warns that changes last only in this tab.

Quotes stay in memory and expire after 45 seconds, measured from the IEX trade time or Kraken observation time. A missing quote stays blank. Kraken shows the 24-hour range and opening price at UTC midnight. IEX shows the daily range and open.

**Additional symbols are quote-only.** Adding one to a list cannot enable candles, Scanner, strategy signals, Copilot research or paper orders for it.

## Set the clock and colors

Select the clock in the upper right. **Device time** follows your current timezone and its daylight-saving rules. **UTC** keeps universal time on screen. **Alternate** switches between the two every five seconds. The preference affects the header. Observation times, chart evidence and paper receipts remain in UTC.

The palette icon opens 50 themes including VS Code–inspired options. Search by name or color, filter by **Dark** or **Light**, and star themes to add them to **Favorites**. Use the arrow keys to browse swatches, Enter to apply and Escape to close. Clock mode, palette and favorites sync across tabs on this device when local storage is available.

**Style studio** inside the palette offers typography, density, glow, reduced motion and six accent choices. Accent colors are checked against the active surfaces. **Reset style** restores defaults. **Layout** on Home controls panel order, desktop column width and linked windows.

## Read the market desk

Choose **Crypto** or **US stocks**, select a watchlist instrument and set a bar interval. The line chart, candles, recent bars and 3D view use the same market history. Select the shield for the source and retrieval time. A retrieval timestamp cannot establish when a trade occurred. Use the bracket keys to change instruments, C to change chart styles, M for moving averages, F for chart focus and 3 to switch between 2D and 3D views.

The [3D surface](../apps/desktop/src/lib/surface.ts) shows trailing returns, mean volume or the high-to-low percentage range. Each column advances by one supplied bar. A window can cross a market closure. Drag to rotate, use arrow keys to inspect, Shift with arrows to rotate and Home to reset. The surface describes history only. The [theme picker](../apps/desktop/src/lib/ThemePicker.svelte) saves your palette locally when browser storage is available.

## Compare historical strategies

The **Rule monitor** tests the most recent completed window under a hypothetical flat or long starting position. Choose a rule to highlight the same logic in the comparison below. The monitor requires 21 contiguous bars and a fresh observation. A stale IEX session or a gap can withhold the monitor even when the earlier study has enough data. The monitor never reads holdings or issues orders. **Ask ChatGPT** opens a [separate, optional explainer](OPENAI.md) for the selected rule.

**Strategy lab** uses the selected instrument's bars to compare a holding benchmark with trend, breakout and mean reversion. Select a rule, adjust the assumed cost per entry and exit, then use the arrow keys on the chart to inspect net return or drawdown. The table covers the full test window.

The [cost sensitivity surface](../apps/desktop/src/lib/costSurface.ts) recalculates the same rule at 21 levels between 0 and 100 basis points per side. Height is cumulative net return. If gross return is positive, the break-even cost is the fee per side that would have reduced the historical net return to zero, under the same turnover assumptions.

The [simulation](../apps/desktop/src/lib/strategy.ts) excludes the latest bar, warms up on the first half and applies fixed signals at the next open. It needs 64 completed bars and at least 10 test bars with 21 consecutive prior bars each. Gaps reset all rules at the previous close, which may have been unavailable for execution. Short rolling samples provide no evidence of future performance.

## Scan connected markets

Choose **Scanner** on the rail or search **Opportunity scanner** with Ctrl+K. Open **Feeds**, validate a sample and enable each authorized market using its switch. **Set up Alpaca IEX** opens the stock feed walkthrough. The board shows one row per core symbol on enabled markets, with its last observed price, recent closes, three rule votes and the age of the ticker observation. Select a row to inspect the rule comparisons and source hashes.

Choose a bar interval and a rule. Under **Scanner limits**, set an entry budget, total open cost ceiling, maximum number of positions and minimum agreeing votes. Majority vote always needs two matching rules to change position. Lowering the vote limit alone does not change how the selected rule works.

Queue updates run without model requests. For a review, obtain [matching news coverage](TRADE_ASSISTANCE.md#required-news-coverage) through a feed or web research, choose **Defined rules** or **OpenAI** and **Connect ChatGPT**. On one idea, inspect **Exact OpenAI request**, confirm permission to share its inputs and select **Scan news**. Both modes require a successful scan before the [paper confirmation](#review-a-paper-order).

**Skip this bar** temporarily hides a suggestion. Select its symbol and **Restore to scan** to bring it back. A decline also sets aside that side for the current bar and records a receipt. Closing a review leaves the ledger unchanged.

## Review a paper order

1. [Build the local tools](TERMINAL_REVIEW.md#run-the-local-desk). Enable a price feed and obtain [qualifying market news](TRADE_ASSISTANCE.md#required-news-coverage) through a feed or web research. Open [Paper](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=5&view=paper) and select an instrument and interval. After a search, wait for a fresh quote and check **Read the cited research** before the separate scan.
2. For a new position, set a budget from $0.01 to $10,000 including fees. A sell closes the entire simulated position. Under **Defined rules**, choose one rule or **Majority vote**. Under **OpenAI**, the model can select a rule or the majority.
3. In either mode, [connect ChatGPT](OPENAI.md#paper-review) in this tab and choose a model. Check the feed labels and **Exact OpenAI request**. Both modes send source IDs and activity labels. OpenAI mode adds three anonymous rule votes. Confirm permission for this scan and choose **Scan news & review**. Each scan uses your ChatGPT plan.
4. A hold, failed scan or unchanged position produces no ticket. On a ticket, inspect **Reviewed feeds** and **Evidence and account**. Check the selected rule, side, quantity, assumed fill, fee and expiry. Choose **Approve paper buy**, **Approve paper sell** or **Decline**. Closing the dialog discards the preview. If the evidence changes or expires, close it and request a fresh scan.
5. Expand a receipt under **Latest activity** to inspect the decision. Select a position to open its market. Indicative P&L excludes exit costs and stays blank when a fresh quote is unavailable.

All fills are hypothetical. Read the [simulation assumptions and limits](TRADE_ASSISTANCE.md) before comparing results.

## Compare paper results

Select **Paper → Performance** or search for **Paper performance** with Ctrl+K. The instrument and time filters apply to paper results. Choose **Net P&L** or **Drawdown** and highlight a method. Drag across the chart or use the arrow keys to inspect a close. Home and End move to the first and last points.

Use **By rule** and **By model** to separate entry decisions. Expand **Closed trades** or **Declined tickets** rows to see times, prices, methods and receipt IDs. The shield beside the title opens [calculation details](TRADE_ASSISTANCE.md#paper-performance). Refresh after a decision in another tab.

Before the first round trip, **Historical replay** opens by default. Its instrument, interval and dates are independent of the paper filters. It uses observed bars only and never creates trades or asks a model to predict the past.

## Inspect a local export

Open **Macro** or **Filings** and choose **Open JSON**. Supply an authorized, normalized JSON array with one object per version, up to 5,000 rows and 2 MiB. Convert raw provider responses first. The [inspector](../apps/desktop/src/components/ResearchDesk.svelte) reads the file in memory until you clear it, replace it or leave. It never uploads the file or adds it to the observation store.

| Fields | Required format |
| --- | --- |
| `source`, `series` | Macro accepts `FRED`, `ALFRED` or `ECB` and a series identifier. Filings accepts `SEC` and a taxonomy-qualified concept such as `us-gaap:Assets`. |
| `period`, `unit`, `value` | Reporting date or period end in `YYYY-MM-DD`, original unit and a quoted decimal without separators or exponents. Only a withdrawn ECB value may be `null`. |
| `publishedAt` | Publication date or UTC timestamp in `YYYY-MM-DDTHH:mm:ssZ`, optionally with milliseconds. |
| `observedAt` | Optional UTC timestamp of actual retrieval. Omit when unknown. |
| SEC only | Include uppercase `symbol`, `cik` as a string of 1–10 digits, `accession` in 10-2-6 digit groups separated by hyphens and `periodStart` as a date for durations or `null` for instant facts. |

Use the UTC cutoff or step arrows to compare versions. **Observed** uses the file's unverified retrieval times and excludes rows without them. **Reconstructed** uses publication times, treating date-only entries as available at 23:59:59.999 UTC. This convention cannot establish intraday availability.

**First in view** means the earliest eligible version in this file. The [parser](../apps/desktop/src/lib/research.ts) groups by source, series, unit, period and issuer CIK, then orders eligible versions by publication time. Duplicate release times within a group and unexpected fields reject the file. Select a row to inspect its versions. Opening a filing link visits an SEC archive index built from the supplied identifiers. The browser cannot verify that the filing contains the fact.

## Service and evidence boundaries

The [native desktop app](TERMINAL_REVIEW.md#run-the-local-desk) manages its connector through private IPC. Browser development uses the loopback server. Static hosting supports local inspection only. All 21 feeds require current authorization. The [19 context feeds](TERMINAL_REVIEW.md#context-feeds) add dated Home readings. News and Strategy Arena include a [GDELT study](INTELLIGENCE.md#us-coverage-and-local-replay) that uses the timestamp of receipt. Imported research files remain separate.

Market switches and manually enabled recurring context choices can [resume after a restart](TERMINAL_REVIEW.md#what-survives-a-restart). A saved choice supplies no permission or cached price. Kraken offers a 24-hour review or optional permission until revoked. Use **Feeds → Kraken → Manage access** to revoke a local grant. A switch only pauses requests. Sign in to ChatGPT again in a new tab or after a reload.

Closing the desktop ends its connector session. The separate [Alpaca relay](TERMINAL_REVIEW.md#market-permissions) can serve a reopened app for up to four hours by default, or until its terminal closes if you chose that option. Press Ctrl+C in the relay terminal to end access. The [GDELT collector](INTELLIGENCE.md#local-news-archive) has its own authorization and stop controls.

- [FRED](../crates/prismatik-market-data/src/adapters/fred.rs) supports an explicit inclusive vintage day via `observations_as_of`. The provider can clip validity bounds to that day. Keep those bounds separate from publication and retrieval times.
- [SEC](../crates/prismatik-market-data/src/adapters/sec_edgar.rs) preserves accession numbers and amendments via `company_facts_with_evidence`. A primary document link requires a unique submission matching issuer, accession, form and filing date by the cutoff, with a safe filename. Missing or ambiguous evidence stays unresolved.

Offline tests cover [10,000 UTC cutoffs](../apps/desktop/scripts/research.test.ts), 10,000 daily FRED cutoffs and SEC amendment matching. They use fixtures and do not verify live availability. Market-qualified browser links leave native `AssetId` resolution unchanged. External FDC3 channels and automatic research ingestion remain [proposals](TERMINAL_REVIEW.md#recommended-next-experiments).
