// Run from apps/desktop after building the debug paper_desk binary.
// Synthetic market and news observations with a fixed reviewer. Only the Rust process
// writes data, inside a newly allocated temporary directory.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createPaperBridge, runPaper } from "../paper-bridge.ts";
import { createNewsBook } from "../paper-news.ts";
import { readContext, releases } from "../src/lib/context.ts";
import { activeFeeds, feedPlan, type ReviewTable } from "../src/lib/newsGate.ts";
import {instruments,type Snapshot} from "../src/lib/markets.ts";
import {rankQueue,scanRows} from "../src/lib/scanBoard.ts";
import { votesFor, type PaperAccount, type PaperProjection, type PerformanceReport, type Proposal } from "../src/lib/paper.ts";
import { pairTrades, compareDeclines, summarize } from "../src/lib/paperPerformance.ts";
import { scanRequest, type ScanNews } from "../src/lib/paperAI.ts";

type SymbolName = "BTC" | "AAPL";
type Side = "buy" | "sell";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const tab = randomBytes(32).toString("hex");
const step = 3_600_000;

// Both markets receive exactly the same artificial $100 quote, signal and
// nominal budget. Only unit precision and the provider wire formats differ.
function snapshot(asset: SymbolName, side: Side, now: number): Snapshot {
  const stock = asset === "AAPL";
  const symbols = stock ? ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"] : ["BTC", "ETH", "SOL", "LINK", "AVAX"];
  const start = new Date(now - 7 * 86_400_000).toISOString().slice(0, 10);
  const paths = stock ? [
    "/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA,TSLA,SPY,QQQ&feed=iex",
    "/v2/stocks/bars?symbols=AAPL&timeframe=1Hour&limit=180&sort=desc&feed=iex&adjustment=raw&start=" + start,
  ] : [
    "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD",
    "/0/public/OHLC?pair=XBTUSD&interval=60",
  ];
  const tail = Math.floor(now / step) * step;
  return {
    asset, interval: 60, retrievedAt: now, provider: stock ? "Alpaca IEX" : "Kraken",
    quotes: symbols.map(symbol => ({
      symbol, price: 100, open: 100, high: 120, low: 80, volume: 1000,
      ...(stock ? { eventTime: now } : {}),
    })),
    evidence: paths.map(path => ({ path, observedAt: now, hash: digest("synthetic-" + path + side + now) })),
    bars: Array.from({ length: 22 }, (_, i) => {
      const close = i === 20 ? (side === "buy" ? 120 : 80) : 100;
      return { time: (tail + (i - 21) * step) / 1000, open: 100, close,
        high: Math.max(100, close), low: Math.min(100, close), volume: 100 };
    }),
  };
}

const syntheticSession = {};
const news = createNewsBook(Date.now,()=>syntheticSession);
const feeds: ReviewTable = {
  "finnhub-crypto": { on: true, attempt: 0 },
};
function publishNews(symbol: SymbolName, quoteAt: number) {
  const observedAt = quoteAt - 1_000;
  if(symbol==="AAPL"){
    const web={symbol,observedAt,hash:digest("synthetic-web-"+observedAt),activity:"routine" as const};
    news.research(tab,web,syntheticSession);
    const plan=feedPlan(symbol,quoteAt,Date.now(),feeds,web);
    assert.deepEqual(plan.labels,[{id:"openai-web",activity:"routine"}]);
    return plan;
  }
  const id = "finnhub-crypto";
  const asOf = new Date((Math.floor(observedAt / step) - 1) * step).toISOString().replace(".000Z", "Z");
  const { metric, unit } = releases[id];
  const reading = readContext({
    provider: id, observedAt, metric, unit, asOf,
    hash: digest("synthetic-" + id + observedAt), value: symbol === "BTC" ? 0 : 2,
  }, id, quoteAt);
  assert.ok(reading);
  feeds[id] = { on: true, attempt: observedAt, reading };
  news.observe(tab, id, reading);
  const plan = feedPlan(symbol, quoteAt, Date.now(), feeds);
  assert.equal(plan.blocked, "");
  assert.deepEqual(plan.labels, [{ id, activity: symbol === "BTC" ? "quiet" : "present" }]);
  return plan;
}

let ballots = 0, scans = 0;
const mockScan: ScanNews = async (nonce, index, labels, votes, signal) => {
  assert.equal(nonce, tab);
  assert.equal(index, 0);
  assert.equal(signal.aborted, false);
  if (votes) {
    assert.deepEqual(Object.keys(votes).sort(), ["breakout", "reversion", "trend"]);
    ballots++;
  }
  scans++;
  const request = scanRequest(labels, votes);
  const ack = "ack=" + labels.map(label => label.id + ":" + label.activity).join(",");
  const answer = ack + "|clear|routine_coverage" + (votes ? "|trend|trend_rule" : "");
  const parsed = request.parse(answer);
  assert.ok(parsed);
  const attribution = { model: "synthetic", promptHash: digest(request.prompt), responseHash: digest(answer) };
  return { verdict: parsed.verdict, rationale: parsed.rationale, ...attribution,
    ...(parsed.decision ? { decision: { ...parsed.decision, ...attribution } } : {}) };
};

const base = resolve(tmpdir());
const temp = await mkdtemp(join(base, "prismatik-paper-smoke-"));
const store = join(temp, "ledger");
const original = { PRISMATIK_PAPER_STORE: process.env.PRISMATIK_PAPER_STORE, PRISMATIK_OFFLINE: process.env.PRISMATIK_OFFLINE };
const localFetch = globalThis.fetch;
const server = createServer();
try {
  assert.equal(dirname(temp), base);
  assert.ok(basename(temp).startsWith("prismatik-paper-smoke-"));
  assert.deepEqual(await readdir(temp), []);
  assert.ok((await stat(resolve("../../target/debug/paper_desk" + (process.platform === "win32" ? ".exe" : "")))).isFile());
  globalThis.fetch = async () => { throw new Error("Provider access disabled in paper smoke test"); };
  process.env.PRISMATIK_PAPER_STORE = store;
  // The middleware gates local simulations on this flag. No market or model
  // connector is installed and the only HTTP client below targets our server.
  process.env.PRISMATIK_OFFLINE = "0";
  const bridge = createPaperBridge({
    scan: mockScan, session: nonce => nonce === tab ? syntheticSession : undefined, news,
  }, input => {
    assert.equal(process.env.PRISMATIK_PAPER_STORE, store);
    return runPaper(input);
  });
  server.on("request", (req, res) => bridge.handler(req, res, () => res.writeHead(404).end()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string" && address.address === "127.0.0.1");
  const origin = "http://127.0.0.1:" + address.port;
  async function post<T>(action: string, headers: Record<string, string> = {}, status = 200): Promise<T> {
    const response = await localFetch(origin + "/__paper/" + action, {
      method: "POST", headers: { origin, "x-prismatik-tab": tab, ...headers },
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json();
    assert.equal(response.status, status, action + " " + (body.error || ""));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return body as T;
  }
  let account = await post<PaperAccount>("status");
  const {risk: initialRisk, ...empty} = account;
  assert.ok(initialRisk && !initialRisk.blocked && initialRisk.changes === 0);
  assert.deepEqual(empty, { count: 0, positions: [], history: [], cashCents: 10_000_000,
    realizedCents: 0, feesCents: 0, root: "0".repeat(64) });
  assert.deepEqual(await post("feeds", { "x-prismatik-feeds": activeFeeds(feeds) }), { ok: true });

  async function decide(symbol: SymbolName, side: Side, action: "approve" | "decline", ai = false) {
    const untilBoundary = step - Date.now() % step;
    if (untilBoundary < 12_000) await wait(untilBoundary + 50);
    const data = snapshot(symbol, side, Date.now());
    const plan = publishNews(symbol, data.evidence[0].observedAt);
    const scan=ai||symbol==="AAPL";
    bridge.observe(tab, symbol, data.interval, data,scan);
    const limits={budgetCents:1_000_000,maxCostCents:2_500_000,maxPositions:5,minVotes:2};
    const rows=scanRows(instruments,{[symbol]:data},data.interval,Date.now(),account,"trend",limits,{});
    const queue=rankQueue(rows);
    assert.equal(queue.length,1);
    assert.equal(queue[0].symbol,symbol);
    assert.equal(queue[0].signal.action,side);
    assert.equal(rankQueue(scanRows(instruments,{[symbol]:data},data.interval,Date.now(),account,"trend",
      limits,{[symbol]:queue[0].key})).length,0);
    assert.equal(rankQueue(scanRows(instruments,{[symbol]:data},data.interval,data.retrievedAt+45000,
      account,"trend",limits,{})).length,0);
    const budget = side === "buy" ? 1_000_000 : 0;
    const path = ["preview", symbol, data.interval, data.retrievedAt, budget, ai ? "ai-0" : "trend"].join("/");
    const headers: Record<string, string> = {
      "x-prismatik-book": account.root,
      "x-prismatik-model": "0",
      "x-prismatik-share": "reviewed-labels-v1",
      "x-prismatik-news": plan.wire,
      ...(scan?{"x-prismatik-scan":symbol,"x-prismatik-limits":"1000000,2500000,5,2"}:{}),
      ...(ai ? { "x-prismatik-votes": side === "buy" ? "long,long,flat" : "flat,flat,long" } : {}),
    };
    if (!account.count) {
      const unapproved = { ...headers };
      delete unapproved["x-prismatik-share"];
      assert.deepEqual(await post(path, unapproved, 409), { error: "news" });
      assert.deepEqual(await post(path, { ...headers, "x-prismatik-news": "unverified" }, 409),
        { error: "newsChanged" });
      assert.equal(scans, 0);
    }
    const proposal = await post<Proposal>(path, headers);
    const review = proposal.review;
    assert.ok(review, proposal.reason);
    assert.equal(review.signal.action, side);
    assert.equal(review.preview.status, "filled");
    assert.equal(review.preview.source, ai ? "openai" : "logic");
    assert.equal(review.preview.rule, "trend");
    assert.equal(review.decision?.model, ai ? "synthetic" : undefined);
    assert.deepEqual(review.preview.decision, review.decision);
    const proof = review.preview.news;
    assert.ok(proof);
    const request = scanRequest(plan.labels, ai ? votesFor(review.signal) : undefined);
    const ack = symbol === "BTC" ? "ack=finnhub-crypto:quiet" : "ack=openai-web:routine";
    const answer = ack + "|clear|routine_coverage" + (ai ? "|trend|trend_rule" : "");
    assert.ok(proof.reviewedAt >= data.evidence[0].observedAt && proof.reviewedAt < proof.validUntil);
    assert.deepEqual(proof, {
      verdict: "clear", rationale: "routine_coverage", model: "synthetic",
      promptHash: digest(request.prompt), responseHash: digest(answer),
      evidenceHash: digest(JSON.stringify({ version: 1, labels: plan.labels, sources: plan.sources })),
      reviewedAt: proof.reviewedAt, validUntil: Math.min(review.preview.expiresAt, plan.until), sources: plan.sources,
    });
    if (ai) assert.deepEqual(review.decision, {
      choice: "trend", rationale: "trend_rule", model: proof.model,
      promptHash: proof.promptHash, responseHash: proof.responseHash,
    });
    assert.deepEqual(review.preview.scan,scan?{...limits,votes:2}:undefined);
    assert.equal(review.preview.tickerHash, data.evidence[0].hash);
    assert.equal(review.preview.barsHash, data.evidence[1].hash);
    assert.deepEqual(await post("status"), account);
    if (!account.count) assert.deepEqual(await readdir(temp), []);
    const token:Record<string,string> = { "x-prismatik-review": review.token, "x-prismatik-news": plan.wire };
    if(scan)token["x-prismatik-scan"]=symbol;
    const updated = await post<PaperProjection>(action, token);
    assert.equal(updated.count, account.count + 1);
    assert.notEqual(updated.root, account.root);
    const receipt = updated.receipt;
    assert.ok(receipt);
    assert.equal(receipt.id, review.preview.id);
    assert.deepEqual(receipt.decision, review.decision);
    assert.deepEqual(receipt.news, proof);
    assert.deepEqual(receipt.scan,review.preview.scan);
    assert.deepEqual(updated.history[0], receipt);
    assert.equal(receipt.status, action === "approve" ? "filled" : "declined");
    if (action === "decline") {
      assert.equal(receipt.alternativeMicros, review.preview.priceMicros);
      assert.deepEqual(updated.positions, account.positions);
      assert.deepEqual([updated.cashCents, updated.realizedCents, updated.feesCents],
        [account.cashCents, account.realizedCents, account.feesCents]);
    } else {
      assert.deepEqual(receipt, { ...review.preview, at: receipt.at });
      assert.equal(receipt.priceMicros, side === "buy" ? 100_050_000 : 99_950_000);
    }
    assert.deepEqual(await post(action, token, 409), { error: "pending" });
    account = await post<PaperAccount>("status");
    assert.deepEqual({ ...account, receipt, duplicate: false }, updated);
  }

  for (const symbol of ["BTC", "AAPL"] as const) await decide(symbol, "buy", "decline");
  await decide("BTC", "buy", "approve");
  const btc = { symbol: "BTC", quantity: 9_990_004_997, priceMicros: 100_050_000, costCents: 1_000_000 };
  const stock = { symbol: "AAPL", quantity: 99, priceMicros: 100_050_000, costCents: 990_991 };
  assert.deepEqual(account.positions, [btc]);
  assert.equal(account.cashCents, 9_000_000);
  await decide("AAPL", "buy", "approve", true);
  assert.deepEqual(account.positions, [stock, btc]);
  assert.equal(account.cashCents, 8_009_009);
  await decide("BTC", "sell", "approve", true);
  assert.deepEqual(account.positions, [stock]);
  assert.equal(account.cashCents, 9_007_009);
  assert.equal(account.realizedCents, -2_000);
  await decide("AAPL", "sell", "approve");
  assert.deepEqual(account.positions, []);
  assert.deepEqual([account.count, account.cashCents, account.realizedCents, account.feesCents],
    [6, 9_996_019, -3_981, 1_991]);
  assert.equal(scans, 6);
  assert.equal(ballots, 2);
  process.env.PRISMATIK_OFFLINE="1";
  const {performance, ...verified}=await post<PerformanceReport>("performance");
  assert.deepEqual(verified,account);
  assert.equal(performance.length,6);
  const trips=pairTrades(performance);
  assert.deepEqual(trips.map(t=>[t.entry.symbol,t.entry.source,t.entry.model,t.mixedExit]),[
    ["BTC","logic",undefined,true],["AAPL","openai","synthetic",true],
  ]);
  assert.deepEqual(compareDeclines(performance).map(d=>[d.status,d.advantagePct]),[["matched",0],["matched",0]]);
  assert.equal(summarize(trips).netCents,account.realizedCents);
  assert.equal(summarize(trips).maxDrawdownCents,3981);
  assert.deepEqual(await post("status"),account);
  const policy={"x-prismatik-book":account.root, "x-prismatik-risk":"100000,2500000,5,0,3981,0"};
  const protectedBook=await post<PaperAccount>("risk",policy);
  assert.equal(protectedBook.risk?.drawdownCents,3981);
  assert.match(protectedBook.risk!.blocked,/drawdown/);
  assert.equal(protectedBook.count,account.count);
  assert.notEqual(protectedBook.root,account.root);
  assert.deepEqual(await post("risk",policy,409),{error:"conflict"});
  assert.deepEqual(await post("status"),protectedBook);
  assert.deepEqual((await post<PerformanceReport>("performance")).performance,performance);
  console.log("Paper smoke passed · 6 synthetic news reviews · 2 matched declines · 4 simulated fills · 2 mocked ballots · reconciled performance · persistent drawdown limit");
} finally {
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
  globalThis.fetch = localFetch;
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  assert.equal(dirname(temp), base);
  assert.ok(basename(temp).startsWith("prismatik-paper-smoke-"));
  await rm(temp, { recursive: true, force: true });
}
