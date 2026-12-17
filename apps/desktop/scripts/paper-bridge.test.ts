import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import { createPaperBridge } from "../paper-bridge.ts";
import { createNewsBook } from "../paper-news.ts";
import { readContext, releases } from "../src/lib/context.ts";
import { feedPlan, newsBinding } from "../src/lib/newsGate.ts";
import type { Effort } from "../src/lib/modelChoice.ts";
import type { Snapshot } from "../src/lib/markets.ts";
import { dollars, fillPrice, quantityFor, votesFor, type PaperProjection, type Proposal } from "../src/lib/paper.ts";
import { scanRequest, type NewsLabel, type NewsScan, type PaperVotes, type ScanNews } from "../src/lib/paperAI.ts";
import { encodeRisk, type PaperRiskLimits } from "../src/lib/paperRisk.ts";

// In-memory Connect requests. No sockets, provider credentials, files or subprocesses.
const now = Date.parse("2026-08-04T16:00:20Z");
const tab = "a".repeat(64), root = "b".repeat(64);
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const provider = "finnhub-crypto";
const { metric, unit } = releases[provider];
const reading = readContext({
  provider, metric, unit, asOf: "2026-08-04T15:00:00Z",
  observedAt: now - 2000, hash: digest("offline-activity"), value: 0,
}, provider, now)!;
const plan = feedPlan("BTC", now - 500, now, { [provider]: { on: true, reading, attempt: reading.observedAt } });
assert.equal(plan.blocked, "");
const wire = { "x-prismatik-news": plan.wire };
const sharing = { "x-prismatik-share": "reviewed-labels-v1", "x-prismatik-model": "2" };
const ledger = { "x-prismatik-book": root };
const book = { ...ledger, ...wire, ...sharing };
const preview = `preview/BTC/5/${now}/10000/`;
const ticket = (token: string) => ({ "x-prismatik-review": token, ...wire });
const scan = { "x-prismatik-scan": "BTC" };
const limits = { "x-prismatik-limits": "10000,2500000,5,2" };
const scanBook = { ...book, ...scan, ...limits };
type Operation = Parameters<NonNullable<Parameters<typeof createPaperBridge>[1]>>[0];
type Reply = Partial<Proposal & PaperProjection> & { error?: string };

function fixture(t: TestContext) {
  const old = process.env.PRISMATIK_OFFLINE;
  process.env.PRISMATIK_OFFLINE = "0";
  const data: Snapshot = {
    provider: "Kraken", asset: "BTC", interval: 5, retrievedAt: now,
    evidence: ["/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD", "/0/public/OHLC?pair=XBTUSD&interval=5"]
      .map((path, i) => ({ path, observedAt: now - (i ? 0 : 500), hash: String(i).repeat(64) })),
    quotes: ["BTC", "ETH", "SOL", "LINK", "AVAX"].map(symbol =>
      ({ symbol, open: 90, price: 100, high: 120, low: 80, volume: 1 })),
    bars: Array.from({ length: 22 }, (_, i) => ({
      time: now / 1000 - 20 + (i - 21) * 300, open: 90, high: i === 20 ? 100 : 90,
      low: 90, close: i === 20 ? 100 : 90, volume: 1,
    })),
  };
  const account: PaperProjection = {
    cashCents: 1_000_000, feesCents: 0, realizedCents: 0, positions: [], history: [], count: 0, root,
  };
  const calls: Operation[] = [];
  const ballots: { nonce: string; model: number; votes: PaperVotes }[] = [];
  const scans: { nonce: string; model: number; labels: NewsLabel[]; votes?: PaperVotes; effort?: Effort }[] = [];
  const state = {
    now, duplicate: false, uncertain: false, session: {} as object | undefined,
    hold: "" as "" | "event_risk" | "insufficient_context",
    mutate: (_result: NewsScan) => {},
  };
  const news = createNewsBook(() => state.now);
  news.enable(tab, provider);
  news.observe(tab, provider, reading);
  const reviewer: ScanNews = async (nonce, model, labels, votes, signal, effort) => {
    assert.equal(signal.aborted, false);
    scans.push({ nonce, model, labels, votes, effort });
    if (votes) ballots.push({ nonce, model, votes });
    const request = scanRequest(labels, votes);
    const ack = "ack=" + labels.map(l => l.id + ":" + l.activity).join(",");
    const text = ack + (state.hold ? "|hold|" + state.hold :
      "|clear|routine_coverage" + (votes ? "|trend|trend_rule" : ""));
    const parsed = request.parse(text);
    assert.ok(parsed);
    const proof = { model: "offline", promptHash: digest(request.prompt), responseHash: digest(text) };
    const result: NewsScan = {
      verdict: parsed.verdict, rationale: parsed.rationale, ...proof,
      ...(parsed.decision ? { decision: { ...parsed.decision, ...proof } } : {}),
    };
    state.mutate(result);
    return result;
  };
  const bridge = createPaperBridge({
    news, scan: reviewer, session: nonce => nonce === tab ? state.session : undefined,
  }, async op => {
    calls.push(op);
    if (op.action === "status") return account;
    if (op.action === "risk") {
      if (op.expectedRoot !== account.root) throw new Error("conflict");
      account.root = "d".repeat(64);
      account.risk = {limits: op.limits, updatedAt: state.now, changes: 1, asOf: Math.floor(now / 86400000) * 86400000,
        todayCents: 0, peakCents: 0, drawdownCents: 0, openCostCents: 0,
        blocked: op.limits.halted ? "New paper entries are paused." : ""};
      return account;
    }
    if (op.action === "performance") return {
      ...account, root:"0".repeat(64), cashCents:state.uncertain?1:10_000_000, performance:[],
    };
    if (op.action === "approve" && state.uncertain) throw new Error("unknown");
    return { ...account, duplicate: state.duplicate, receipt: {
      ...op, status: op.action === "decline" ? "declined" : "filled", at: state.now,
      quantity: 1, feeCents: 1, amountCents: 100, realizedCents: 0, reason: "",
    } };
  }, () => state.now);
  const observe = (nonce = tab) => bridge.observe(nonce, data.asset, data.interval, structuredClone(data));
  function observeScan(symbol = "BTC") {
    const snapshot = structuredClone(data);
    snapshot.asset = symbol;
    snapshot.retrievedAt = snapshot.evidence[1].observedAt = state.now;
    snapshot.evidence[0].observedAt = state.now - 500;
    snapshot.evidence[1].path = "/0/public/OHLC?pair=" + (symbol === "BTC" ? "XBT" : symbol) + "USD&interval=5";
    bridge.observe(tab, symbol, snapshot.interval, snapshot, true);
  }
  t.after(() => {
    bridge.observe(tab, data.asset, data.interval, null);
    for (const symbol of ["BTC", "ETH"]) bridge.observe(tab, symbol, data.interval, null, true);
    if (old === undefined) delete process.env.PRISMATIK_OFFLINE;
    else process.env.PRISMATIK_OFFLINE = old;
  });
  async function post(path: string, headers: Record<string, string> = {}) {
    const req = {
      url: "/__paper/" + path, method: "POST", socket: { localPort: 1420, remoteAddress: "127.0.0.1" },
      headers: { host: "127.0.0.1:1420", origin: "http://127.0.0.1:1420", "x-prismatik-tab": tab, ...headers },
    };
    let body = "";
    const res = Object.assign(new EventEmitter(), {
      statusCode: 0, setHeader() {}, end(value: string) { body = value; },
    });
    type Args = Parameters<typeof bridge.handler>;
    await bridge.handler(req as unknown as Args[0], res as unknown as Args[1], () => assert.fail("Unexpected route"));
    return { status: res.statusCode, ...JSON.parse(body) as Reply };
  }
  return { data, observe, observeScan, account, post, calls, ballots, scans, news, state };
}

test("account policy edits require an exact book and cancel old review capabilities across tabs", async t => {
  const { observe, observeScan, post, calls, ballots } = fixture(t);
  const settings: PaperRiskLimits = {maxEntryCents: 50_000, maxCostCents: 100_000, maxPositions: 2,
    dailyLossCents: 2_500, maxDrawdownCents: 20_000, halted: true};
  const policy = { ...ledger, "x-prismatik-risk": encodeRisk(settings) };
  const path = preview + "trend";
  observe();
  observeScan();
  const one = (await post(path, book)).review!;
  const two = (await post(path, scanBook)).review!;
  process.env.PRISMATIK_OFFLINE = "1";
  assert.equal((await post("risk", {...policy, origin:"https://example.invalid"})).status,403);
  for (const headers of [book, {...policy, ...scan}, {...policy, ...ticket(one.token)},
    {...policy, "x-prismatik-book":"bad"}, {...policy, "x-prismatik-risk":"50000,100000,2,2500,20000,1,0"}]) {
    assert.equal((await post("risk", headers)).error, "invalid");
  }
  assert.equal(calls.some(op => op.action === "risk"), false);
  const result = await post("risk", {...policy, "x-prismatik-tab":"e".repeat(64)});
  assert.deepEqual(result.risk?.limits, settings);
  assert.deepEqual(calls.at(-1), {action:"risk", expectedRoot:root, limits:settings});
  assert.equal((await post("risk", policy)).error, "conflict");
  process.env.PRISMATIK_OFFLINE = "0";
  assert.equal((await post("approve", ticket(one.token))).error, "pending");
  assert.equal((await post("approve", {...scan, ...ticket(two.token)})).error, "pending");
  const changed = {"x-prismatik-book":result.root!};
  assert.match((await post(preview + "ai-0", changed)).reason!, /paused/);
  assert.match((await post(path, {...scanBook, ...changed})).reason!, /paused/);
  assert.equal(ballots.length, 0);
  assert.equal(calls.some(op => op.action === "approve"), false);
});

test("scanner and normal approvals are isolated, with a separate server-bound ticket per symbol", async t => {
  const { observe, observeScan, post, calls } = fixture(t);
  const path = preview + "trend";
  observeScan();
  assert.equal((await post(path, book)).error, "stale");
  assert.equal((await post(path, { ...scanBook, "x-prismatik-scan": "ETH" })).error, "stale");
  const btc = (await post(path, scanBook)).review!;
  const bound = { budgetCents: 10000, maxCostCents: 2500000, maxPositions: 5, minVotes: 2, votes: 2 };
  assert.deepEqual(btc.preview.scan, bound);
  observeScan("ETH");
  const eth = { "x-prismatik-scan": "ETH" };
  const other = (await post(path.replace("BTC", "ETH"), { ...scanBook, ...eth })).review!;
  assert.equal((await post("approve", { ...eth, ...ticket(btc.token) })).error, "pending");
  observe();
  const normal = (await post(path, book)).review!;
  assert.equal(normal.preview.scan, undefined);
  assert.notEqual(normal.preview.id, btc.preview.id);
  assert.equal((await post("approve", ticket(btc.token))).error, "pending");
  assert.equal((await post("approve", { ...scan, ...ticket(normal.token) })).error, "pending");
  const fill = await post("approve", { ...scan, ...ticket(btc.token) });
  assert.equal(fill.receipt?.status, "filled");
  assert.deepEqual(fill.receipt?.scan, bound);
  const refused = await post("decline", { ...eth, ...ticket(other.token) });
  assert.equal(refused.receipt?.status, "declined");
  assert.deepEqual(refused.receipt?.scan, bound);
  assert.equal((await post("approve", { ...scan, ...ticket(btc.token) })).error, "pending");
  assert.equal(calls.filter(call => call.action === "approve").length, 1);
});

test("a newer watchlist observation on another symbol can invalidate an existing scanner review", async t => {
  const { observeScan, post, data, state, calls } = fixture(t);
  observeScan();
  const review = (await post(preview + "trend", scanBook)).review!;
  for (const price of [101, 100]) {
    data.quotes[0].price = price;
    state.now += 1000;
    observeScan("ETH");
  }
  assert.equal((await post("approve", { ...scan, ...ticket(review.token) })).error, "changed");
  assert.ok(!calls.some(call => call.action === "approve"));
});

test("scanner cannot use normal observations or bypass malformed, mismatched and failing limits", async t => {
  const { observe, observeScan, post, calls, account } = fixture(t);
  const path = preview + "consensus";
  observe();
  assert.equal((await post(path, scanBook)).error, "stale");
  assert.equal((await post(path, { ...book, ...limits })).error, "invalid");
  observeScan();
  assert.equal((await post(path, { ...book, ...scan })).error, "invalid");
  assert.equal((await post(path, { ...scanBook, "x-prismatik-scan": "UNKNOWN" })).error, "invalid");
  assert.equal((await post(path.replace("BTC", "ETH"), scanBook)).error, "changed");
  for (const bad of ["", "-1,2500000,5,2", "10000,2500000,5", "10000,2500000,5,4", "10000,2500000,5,2,1"]) {
    assert.equal((await post(path, { ...scanBook, "x-prismatik-limits": bad })).error, "invalid");
  }
  for (const bad of ["9999,2500000,5,2", "10000,9999,5,2", "10000,2500000,0,2", "10000,2500000,5,3"]) {
    assert.equal((await post(path, { ...scanBook, "x-prismatik-limits": bad })).error, "risk");
  }
  assert.equal((await post(path.replace("/10000/", "/0/"), scanBook)).error, "invalid");
  account.cashCents = 9999;
  assert.equal((await post(path, scanBook)).error, "risk");
  assert.ok(calls.every(call => call.action === "status"));
});

test("performance is read-only offline, checks the local origin and refuses inconsistent books", async t => {
  const {post,calls,ballots,state}=fixture(t);
  process.env.PRISMATIK_OFFLINE="1";
  assert.equal((await post("performance",{origin:"https://example.invalid"})).status,403);
  assert.equal((await post("performance",{"content-length":"1"})).status,403);
  assert.equal((await post("performance?symbol=BTC")).error,"offline");
  assert.deepEqual((await post("performance")).performance,[]);
  state.uncertain=true;
  assert.equal((await post("performance")).error,"integrity");
  assert.deepEqual(calls,[{action:"performance"},{action:"performance"}]);
  assert.deepEqual(ballots,[]);
});

test("paper previews bind the local tab, exact snapshot, budget and ledger root", async t => {
  const { observe, post, calls } = fixture(t);
  const path = preview + "trend";
  assert.equal((await post(path, book)).error, "stale");
  observe();
  const denied: Record<string,string>[] = [
    { origin: "https://example.invalid" }, { "x-prismatik-tab": "short" }, { "content-length": "1" },
  ];
  for (const headers of denied) {
    assert.equal((await post(path, { ...book, ...headers })).status, 403);
  }
  assert.equal((await post(path, { ...book, "x-prismatik-tab": "c".repeat(64) })).error, "stale");
  for (const bad of [path.replace("BTC", "ETH"), path.replace("/5/", "/1/"), path.replace(String(now), String(now - 1))]) {
    assert.equal((await post(bad, book)).error, "changed");
  }
  assert.equal((await post(path + "?price=1", book)).error, "invalid");
  assert.equal(calls.length, 0);
  assert.equal((await post(path)).error, "conflict");
  assert.equal((await post(path.replace("/10000/", "/1000001/"), book)).error, "invalid");
  process.env.PRISMATIK_OFFLINE = "1";
  assert.equal((await post(path, book)).error, "offline");
  assert.ok(calls.every(op => op.action === "status"));
});

test("approval uses exactly the server preview once, with no client-supplied fill terms", async t => {
  const { post, observe, calls, scans } = fixture(t);
  observe();
  const { review } = await post(preview + "trend", book);
  assert.ok(review);
  assert.match(review.token, /^[a-f0-9]{64}$/);
  const order = calls.at(-1)!;
  assert.ok(order.action === "preview" && order.side === "buy");
  assert.equal(order.priceMicros, 100_000_000);
  assert.equal(order.expectedRoot, root);
  assert.equal(order.id, review.preview.id);
  assert.deepEqual(scans, [{ nonce: tab, model: 2, labels: [{ id: provider, activity: "quiet" }], votes: undefined, effort: "default" }]);
  assert.equal(order.decision, undefined);
  assert.deepEqual(order.news, {
    verdict: "clear", rationale: "routine_coverage", model: "offline", reviewedAt: now,
    validUntil: Math.min(plan.until, order.expiresAt), sources: plan.sources,
    evidenceHash: digest(JSON.stringify({ version: 1, labels: plan.labels, sources: plan.sources })),
    promptHash: digest(scanRequest(plan.labels).prompt),
    responseHash: digest("ack=finnhub-crypto:quiet|clear|routine_coverage"),
  });
  assert.equal((await post("approve", ticket("f".repeat(64)))).error, "pending");
  assert.equal((await post("approve", { ...ticket(review.token), "content-length": "8" })).status, 403);
  assert.equal((await post("approve", ticket(review.token))).receipt?.status, "filled");
  assert.deepEqual(calls.at(-1), { ...order, action: "approve" });
  assert.equal((await post("approve", ticket(review.token))).error, "pending");
  assert.equal(calls.filter(op => op.action === "approve").length, 1);
});

test("the selected effort binds paper consent and reaches the same scan in both modes", async t => {
  const { post, observe, observeScan, scans } = fixture(t);
  observe();
  observeScan();
  const votes: PaperVotes = { trend: "long", breakout: "long", reversion: "flat" };
  for (const ai of [true, false]) {
    assert.notEqual(newsBinding("BTC", plan, 2, ai, votes), newsBinding("BTC", plan, 2, ai, votes, "low"));
  }
  assert.equal((await post(preview + "trend", { ...book, "x-prismatik-effort": "low,high" })).error, "models");
  assert.equal(scans.length, 0);
  assert.ok((await post(preview + "trend", { ...book, "x-prismatik-effort": "low" })).review);
  assert.ok((await post(preview + "ai-2", { ...scanBook, "x-prismatik-votes": "long,long,flat",
    "x-prismatik-effort": "medium" })).review);
  assert.deepEqual(scans.map(s => s.effort), ["low", "medium"]);
});

test("rules and scanner require consent, a matching wire and current server-side feed observations", async t => {
  const { post, observe, observeScan, calls, scans, state, news } = fixture(t);
  observe();
  observeScan();
  const path = preview + "trend";
  for (const extra of [{}, { ...scan, ...limits }]) {
    const base = { ...ledger, ...extra };
    assert.equal((await post(path, { ...base, ...wire, "x-prismatik-model": "2" })).error, "news");
    assert.equal((await post(path, { ...base, ...wire, ...sharing, "x-prismatik-share": "yes" })).error, "news");
    assert.equal((await post(path, { ...base, ...sharing })).error, "news");
    assert.equal((await post(path, { ...base, ...sharing, "x-prismatik-model": "02", ...wire })).error, "news");
    assert.equal((await post(path, { ...base, ...sharing, ...wire, "x-prismatik-votes": "long,long,flat" })).error, "invalid");
    for (const forged of [
      plan.wire.replace("quiet", "present"), plan.wire.replace(provider, "finnhub-news"),
      plan.wire.replace(reading.hash, root), plan.wire + "," + plan.wire,
    ]) {
      assert.equal((await post(path, { ...base, ...sharing, "x-prismatik-news": forged })).error, "newsChanged");
    }
  }
  state.session = undefined;
  assert.equal((await post(path, book)).error, "expired");
  state.session = {};
  assert.equal((await post("feeds", { ...scan, "x-prismatik-feeds": provider })).error, "invalid");
  assert.equal((await post("feeds", { "x-prismatik-feeds": "arbitrary" })).error, "invalid");
  assert.equal((await post("feeds", { "x-prismatik-feeds": "-" })).status, 200);
  assert.equal((await post(path, book)).error, "newsChanged");
  assert.equal((await post("feeds", { "x-prismatik-feeds": provider })).status, 200);
  news.observe(tab, provider, undefined);
  assert.equal((await post(path, scanBook)).error, "newsChanged");
  assert.equal(scans.length, 0);
  assert.ok(calls.every(op => op.action === "status"));
});

test("a missing or changed approval wire, replacement session or changed feed consumes the ticket", async t => {
  const { post, observe, observeScan, calls, state, news } = fixture(t);
  observe();
  observeScan();
  const path = preview + "trend";
  const invalidWire: Record<string, string>[] = [{}, { "x-prismatik-news": "changed" }];
  for (const [headers, extra] of [[book, {}], [scanBook, scan]] as const) {
    for (const wireHeader of invalidWire) {
      const { review } = await post(path, headers);
      assert.ok(review);
      const missing = { ...extra, ...wireHeader, "x-prismatik-review": review.token };
      assert.equal((await post("approve", missing)).error, "newsChanged");
      assert.equal((await post("approve", { ...extra, ...ticket(review.token) })).error, "pending");
    }
    const prior = (await post(path, headers)).review!;
    state.session = {};
    assert.equal((await post("approve", { ...extra, ...ticket(prior.token) })).error, "expired");
    const changed = (await post(path, headers)).review!;
    await post("feeds", { "x-prismatik-feeds": "-" });
    await post("feeds", { "x-prismatik-feeds": provider });
    assert.equal((await post("approve", { ...extra, ...ticket(changed.token) })).error, "newsChanged");
    const interrupted = (await post(path, headers)).review!;
    news.observe(tab, provider, undefined);
    news.observe(tab, provider, reading);
    assert.equal((await post("approve", { ...extra, ...ticket(interrupted.token) })).error, "newsChanged");
  }
  const normal = (await post(path, book)).review!;
  const scanner = (await post(path, scanBook)).review!;
  news.observe(tab, provider, { ...reading, observedAt: reading.observedAt + 1, hash: digest("replacement") });
  assert.equal((await post("approve", ticket(normal.token))).error, "newsChanged");
  assert.equal((await post("approve", { ...scan, ...ticket(scanner.token) })).error, "newsChanged");
  assert.ok(!calls.some(op => op.action === "approve"));
});

test("hold, tampered model output or changes during a scan never reach a writer preview", async t => {
  const { post, observe, observeScan, state, calls, news } = fixture(t);
  observe();
  observeScan();
  const path = preview + "trend";
  for (const headers of [book, scanBook]) {
    state.mutate = () => {};
    state.hold = "event_risk";
    const held = await post(path, headers);
    assert.match(held.reason!, /event risk/);
    assert.equal(held.review, undefined);
    state.hold = "";
    for (const change of [
      { promptHash: root }, { responseHash: root }, { model: "wrong\nmodel" },
      { rationale: "event_risk" as const, responseHash: digest("ack=finnhub-crypto:quiet|clear|event_risk") },
    ]) {
      state.mutate = result => Object.assign(result, change);
      assert.equal((await post(path, headers)).error, "incomplete");
    }
    state.mutate = result => { result.decision!.model = "swapped"; };
    assert.equal((await post(preview + "ai-2", { ...headers, "x-prismatik-votes": "long,long,flat" })).error, "incomplete");
  }
  state.mutate = () => { state.session = {}; };
  assert.equal((await post(path, book)).error, "expired");
  state.mutate = () => news.observe(tab, provider, { ...reading, hash: digest("revised") });
  assert.equal((await post(path, scanBook)).error, "newsChanged");
  assert.ok(calls.every(op => op.action === "status"));
});

test("older arrivals cannot restore a superseded market or create ambiguous approvals",async t=>{
  const {post,observe,data}=fixture(t);
  observe();
  const path=preview+"trend";
  const review=(await post(path,book)).review!;
  data.retrievedAt=data.evidence[1].observedAt=now-100;
  data.quotes[0].price=104;
  observe();
  assert.equal((await post(path.replace(String(now),String(now-100)),book)).error,"changed");
  data.retrievedAt=data.evidence[1].observedAt=now;
  observe();
  assert.equal((await post("approve",ticket(review.token))).error,"stale");
});

test("expired, repriced and duplicate previews cannot reach an approval", async t => {
  const { post, observe, calls, state, data } = fixture(t);
  observe();
  const path = preview + "consensus";
  state.duplicate = true;
  assert.equal((await post(path, book)).error, "conflict");
  state.duplicate = false;
  const review = (await post(path, book)).review!;
  data.quotes[0].price = 102;
  data.retrievedAt = data.evidence[1].observedAt = ++state.now;
  observe();
  assert.equal((await post("approve", ticket(review.token))).error, "changed");
  const next = (await post(path.replace(String(now), String(state.now)), book)).review!;
  state.now = next.signal.expiresAt;
  assert.equal((await post("approve", ticket(next.token))).error, "stale");
  assert.ok(calls.every(op => op.action === "status" || op.action === "preview"));
});

test("an intervening price excursion invalidates review even if the price recovers",async t=>{
  const {post,observe,calls,data,state}=fixture(t);
  observe();
  const {review}=await post(preview+"trend",book);
  assert.ok(review);
  for(const price of [101,100]){
    data.quotes[0].price=price;
    data.retrievedAt=data.evidence[1].observedAt=++state.now;
    observe();
  }
  assert.equal((await post("approve",ticket(review.token))).error,"changed");
  assert.ok(!calls.some(c=>c.action==="approve"));
});

test("declines and uncertain writer outcomes consume only the matching review", async t => {
  const { post, observe, calls, state } = fixture(t);
  observe();
  const path = preview + "breakout";
  const first = (await post(path, book)).review!;
  const second = (await post(path, book)).review!;
  assert.equal((await post("decline", ticket(first.token))).error, "pending");
  assert.equal((await post("decline", ticket(second.token))).receipt?.status, "declined");
  assert.equal((await post("approve", ticket(second.token))).error, "pending");
  state.uncertain = true;
  const final = (await post(path, book)).review!;
  assert.equal((await post("approve", ticket(final.token))).error, "unknown");
  assert.equal((await post("approve", ticket(final.token))).error, "pending");
  assert.deepEqual(calls.filter(op => op.action !== "status" && op.action !== "preview").map(op => op.action),
    ["decline", "approve"]);
});

test("AI review binds the exact three anonymous votes and abstention creates no ticket", async t => {
  const { post, observe, calls, state, ballots } = fixture(t);
  observe();
  const path = preview + "ai-2";
  const headers = { ...book, "x-prismatik-votes": "long,long,flat" };
  assert.equal((await post(path, book)).error, "changed");
  assert.equal((await post(path, { ...book, "x-prismatik-votes": "flat,long,long" })).error, "changed");
  assert.equal((await post(path, { ...headers, "x-prismatik-model": "1" })).error, "news");
  assert.equal(ballots.length, 0);
  state.hold = "insufficient_context";
  const skipped = await post(path, headers);
  assert.match(skipped.reason!, /insufficient news context/);
  assert.equal(skipped.decision, undefined);
  assert.equal(skipped.review, undefined);
  assert.ok(calls.every(op => op.action === "status"));
  assert.deepEqual(ballots, [{ nonce: tab, model: 2, votes: { trend: "long", breakout: "long", reversion: "flat" } }]);
  state.hold = "";
  const review = (await post(path, headers)).review!;
  assert.equal(review.preview.source, "openai");
  assert.equal(review.preview.rule, "trend");
  assert.equal(review.decision?.responseHash, review.preview.news?.responseHash);
  assert.equal(review.decision?.promptHash, digest(scanRequest(plan.labels, ballots[0].votes).prompt));
  assert.deepEqual(votesFor(review.signal), ballots[0].votes);
  assert.throws(() => votesFor({ ...review.signal, rows: [] }));
});

test("paper helpers preserve shares, fractional units, signed cents and fill precision", () => {
  assert.equal(quantityFor("BTC", 100_000_001), "1.00000001");
  assert.equal(quantityFor("MSFT", 2000), "2,000");
  assert.equal(dollars(-101), "-$1.01");
  assert.equal(fillPrice(1_000_001), "$1.000001");
});
