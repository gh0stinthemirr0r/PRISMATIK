# ChatGPT in PRISMATIK

## Connect a local account

1. Start the [local desk](../README.md#run-locally) on your computer. Open [Integrations](http://127.0.0.1:1420/workspace/integrations) and select **OpenAI settings**, or choose **Ask ChatGPT** in Strategy. You can use Integrations with no market feed.
2. Review the question preview. **Continue with ChatGPT** opens OpenAI in a separate tab. Check the app name, permissions and workspace. Only approve if you want to use that account and plan. Keep credentials and callback URLs private.
3. Return to PRISMATIK when the browser confirms the connection. Choose a model from the account's list, a rule and a question. Review **Exact request** before pressing **Ask ChatGPT**. Each submitted request uses plan capacity. Sign-in alone never asks the model a question.
4. **Sign out** ends this tab's local connection. **Forget on this device** clears the remembered registration and disconnects sessions on this server. Use [ChatGPT settings](https://chatgpt.com/settings/usage) to manage the plan and revoke provider access separately.

This integration targets free, open-source, locally hosted installations. Eligibility is determined by OpenAI and can change. See [Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart) for plan access. The [deployment guide](https://developers.openai.com/siwc/token-sharing-open-source) directs paid or remotely hosted offerings to a separate [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/). No API key or billing fallback is configured.

## Choosing a model and reasoning effort

PRISMATIK lists visible models in the order returned by the [signed-in account](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Switching accounts refreshes the list. **Model default** leaves the effort setting out of the request. When the catalog includes [reasoning presets](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/openai_models.rs), the selector offers only those supported by the [Responses API](https://developers.openai.com/api/docs/guides/reasoning) and the chosen model. Some accounts may report no presets.

**Suggested** is a local starting point. Briefs and time-limited paper scans favor low effort, lessons favor medium, and source comparisons favor high. The first listed model reporting that level is suggested. If none does, the first model and its default are suggested. These choices reflect task length and time constraints. PRISMATIK has no benchmark ranking for models on this account.

**Apply** changes the controls without sending anything. Changing models resets effort to the model default. Changing model or effort requires fresh sharing consent for a paper scan. Higher levels can take longer and consume more plan capacity. Review deadlines stay fixed. Unsupported requests fail without automatic retries.

## Cited web research

In the [Intelligence center](http://127.0.0.1:1420/workspace?market=stocks&asset=SPY&interval=15&view=command), choose a symbol, then **Copilot** and **Web research**. Review the exact request and confirm sharing before selecting **Search & compare sources**. The model searches for recent public reporting and compares it with announcements. No typed question, portfolio data, private feed material or article body is sent from PRISMATIK. Search providers may receive queries. The [sign-in preview](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) leaves search availability to the model and workspace. Each request uses plan capacity. This workflow never starts automatically.

A report must include a completed [web search](https://developers.openai.com/api/docs/guides/tools-web-search), a completed answer and clickable inline citations. Follow those links to verify the claims and dates. The prompt requests the last 24 hours. Local checks can only verify whether the reported latest date is today or yesterday in UTC and whether the citations include at least two different hostnames. Two hosts can repeat one account. PRISMATIK cannot verify publisher independence, accuracy, exact article age or access to full text. Missing coverage and conflicts should lead to uncertainty.

For ten minutes from local receipt, a report participates in the same symbol's paper checks within this signed-in tab. Material events and uncertainty force a hold. A routine report can provide primary news context while GDELT is unavailable. The report cannot override other required checks. Wait for a quote captured after the search. Request the separate paper scan when ready. The local server retains a risk label and hash in memory for review. The report and citations stay in the tab. A receipt records the source hash and timestamp. Web research creates no historical news batches and never initiates a trade.

## Paper review

Every new paper entry and exit requires an OpenAI news scan in **Defined rules** and **OpenAI**, including scanner candidates. Monitoring, local research and ledger replay can run without signing in. Scanning never starts in the background.

1. Enable an authorized market feed. Use a current [web report](#cited-web-research) for that symbol or enable a matching news feed in [Feeds](http://127.0.0.1:1420/workspace/integrations). US equities and ETFs accept GDELT US stock market or Finnhub market news. Bitcoin accepts GDELT Bitcoin or Finnhub crypto. Other crypto pairs can use Finnhub crypto. Additional enabled US topics apply to equities. Recent BLS checks supplement either market. Apple 8-K checks apply only to AAPL.
2. Open [Paper](http://127.0.0.1:1420/workspace?market=crypto&asset=BTC&interval=5&view=paper) or **Scanner** in the same tab with the [local engine](TERMINAL_REVIEW.md#run-the-local-desk). Connect ChatGPT and choose a model. Under **Defined rules**, you choose the rule. **OpenAI** also asks the model to choose a rule or majority from three anonymous long or flat votes, which may depend on the simulated position.
3. Expand **Exact OpenAI request**. Each [prompt](../apps/desktop/src/lib/paperAI.ts) contains fixed instructions, source IDs, activity labels and, only for model selection, the votes. IDs can reveal the market, topic or issuer. Article text, raw figures, prices, holdings, order terms and imported files stay local. Confirm you have permission to share the derived labels and any votes for this request. Local collection permission alone does not grant sharing rights. Choose **Scan news & review** or **Scan news**. One request uses your plan, including when the model holds.
4. Review any resulting paper ticket separately. Only you can approve it. A hold, abstention, incomplete acknowledgment, failed request, expired session or stale evidence blocks approval. There is no automatic retry or alternate reviewer.

The [local server](../apps/desktop/paper-news.ts) derives the [labels](../apps/desktop/src/lib/newsGate.ts) independently from verified observations available by quote time. GDELT requires at least eight prior bins and ten prior mentions. The model sees whether the share of coverage is zero, below, at or above its pooled baseline. At twice the prior share or higher, clearance is impossible. A newer observed CPI period or Apple filing day also forces a hold. A first release observation establishes a baseline. Finnhub reports activity in the last completed hour. The model checks for unusual breadth and disagreement across topics. These summaries cannot establish sentiment, the absence of risk or future direction.

The model must acknowledge every label in order and return an allowed decision. Local code checks the completed answer, computes order terms and verifies the same account, session and evidence again before approval. The [paper receipt](TRADE_ASSISTANCE.md) includes source timestamps and hashes, model, review time, expiry, reason and hashes of the evidence, prompt and response. Earlier receipts remain readable.

## Copilot briefs

On Home, select **OpenAI brief** in Copilot. Choose a connected model, inspect **Exact request** and select **Generate brief** for a symbol with current rule readings. This explicitly sends three anonymous long or flat targets and a fixed educational question. The server reconstructs one of eight [briefs](../apps/desktop/src/lib/brief.ts) from a three-bit code. Symbols, user-entered text, raw observations, account details and research files stay local. Targets can depend on the simulated position. A brief consumes plan capacity and returns unverified commentary. It cannot change a signal or prepare a ticket. Local questions and monitoring agents use no model capacity.

## Data boundaries

For educational questions the [lesson catalog](../apps/desktop/src/lib/lessons.ts) offers four rules and three questions. The server reconstructs the selected lesson without votes. Treat its text as unverified educational material. It cannot alter the simulation.

The connector accepts no free-form prompts or imported files, chat history or broker credentials. OpenAI receives the chosen model, prompt, authorization and network metadata needed for the request. All modes share this tab's session and a five-second minimum between model requests on the local server.

- The [local server](../apps/desktop/openai-bridge.ts) checks the IPv4 loopback peer, exact host and origin, per-tab random capability and request shape. It uses a separate short-lived loopback callback listener. Keep both processes on a trusted single-user device.
- [Authorization](../apps/desktop/openai-auth.ts) follows [OpenAI's public-client flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in). It validates state, PKCE, nonce, issuer, audience, expiration, signature and granted scopes. The app requests OpenAI's documented identity and plan scopes. It discards the ID and refresh tokens. The bearer token remains in local server memory for at most one hour. A reload loses the tab capability and requires sign-in again.
- The host UUID and local HMAC key live in `~/.prismatik/openai-host.json`. The last issued client ID and keyed identity digest live in `~/.prismatik/openai-registration.json`. A new verified registration replaces the remembered one. Do not share these files. Unix requires private permissions on the directory and records. Windows inherits user profile permissions. Forgetting the registration leaves the host ID intact.
- The [inference client](../apps/desktop/openai-provider.ts) follows the [model catalog and Responses API contract](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) with streaming enabled and `store: false`. It discards partial responses and never retries usage automatically. Review answers against the local rule. A plan limit or cancellation can still consume usage.

## Troubleshooting

If a browser blocks the window, use **Reopen sign-in**. Complete authorization within ten minutes. If startup fails, check the loopback URL, local profile permissions and offline setting. For a plan error, check the selected workspace, granted permissions and usage. The local monitor runs independently. Keep the same development server running during sign-in.

The [authorization](../apps/desktop/scripts/openai-auth.test.ts), [local callback](../apps/desktop/scripts/openai-bridge.test.ts) and [provider](../apps/desktop/scripts/openai-provider.test.ts) tests use temporary profiles or offline fixtures. They exercise errors as well as success. They cannot verify eligibility, live provider availability or plan limits for an actual account.
