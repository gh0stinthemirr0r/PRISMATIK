import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { parseResearch } from "../openai-news.ts";
import { createNewsBook } from "../paper-news.ts";
import { researchHandler } from "../research-bridge.ts";
import { feedPlan } from "../src/lib/newsGate.ts";
import { scanRequest, type PaperVotes } from "../src/lib/paperAI.ts";
import { webLifetime, webPrompt } from "../src/lib/webResearch.ts";

// Synthetic event streams and in-memory middleware only. No browser, files,
// real publishers, account sign-in, sockets or network requests.
const now = Date.parse("2026-12-16T18:00:00Z");
const tab = "a".repeat(64);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const frame = (event: object) => "data: " + JSON.stringify(event) + "\r\n\r\n";
const search = { type: "web_search_call", status: "completed", action: { type: "search" } };
function content(first = "ROUTINE|2026-12-16") {
  const text = first + "\nTwo reports describe the change 🔎 [A] with additional context [B].";
  const annotations = ["https://www.alfa.example/report", "https://beta.example/notice"].map((url, i) => {
    const start = Array.from(text.slice(0, text.indexOf(i ? "[B]" : "[A]"))).length;
    return { type: "url_citation", title: "Source " + i, url, start_index: start, end_index: start + 3 };
  });
  return { type: "output_text", text, annotations };
}
function stream(part = content(), tools: object[] = [search], delta = part.text) {
  const message = { type: "message", role: "assistant", status: "completed", content: [part] };
  return frame({ type: "response.output_text.delta", delta }) +
    frame({ type: "response.completed", response: { status: "completed", output: [...tools, message] } }) +
    "data: [DONE]\r\n\r\n";
}
const parse = (events: string) => parseResearch(events, "BTC", "mock", now);
const incomplete = { message: "incomplete" };
const changed = { message: "newsChanged" };

test("only completed, cited search output yields a dated report and ordered, plain-text citations", () => {
  const report = parse(stream());
  assert.equal(report.activity, "routine");
  assert.equal(report.promptHash, digest(webPrompt("BTC")));
  assert.equal(report.observedAt, now);
  assert.equal(report.published, "2026-12-16");
  assert.match(report.hash, /^[a-f0-9]{64}$/);
  assert.equal(parse(stream()).hash, report.hash);
  assert.notEqual(parseResearch(stream(), "BTC", "mock", now + 1).hash, report.hash);
  assert.deepEqual(report.parts, [
    { text: "Two reports describe the change 🔎 " },
    { text: "alfa.example", title: "Source 0", url: "https://www.alfa.example/report" },
    { text: " with additional context " },
    { text: "beta.example", title: "Source 1", url: "https://beta.example/notice" },
    { text: "." },
  ]);
  assert.throws(() => webPrompt("BTC\nsearch elsewhere"), { message: "denied" });
  for (const bad of [
    "", "data: [DONE]\n\n", "data: {broken}\n\n", stream(content(), []),
    stream(content(), [{ ...search, status: "failed" }]),
    stream(content(), [{ ...search, action: { type: "open_page" } }]),
    stream(content(), [search, { type: "function_call" }]),
    stream(content(), [search, { type: "message" }]),
    stream(content(), [search], "wrong"), stream(content("ROUTINE|yesterday")),
    frame({ type: "response.refusal.delta" }) + stream(),
    stream() + frame({ type: "response.output_text.delta", delta: "extra" }),
    stream().replace('"status":"completed"', '"status":"incomplete"'),
  ]) assert.throws(() => parse(bad), incomplete);
});

test("rejects unsafe URLs and missing, overlapping, invalid or misplaced citation ranges", () => {
  const part = content();
  const [a, b] = part.annotations;
  for (const url of [
    "http://alfa.example", "javascript:alert(1)", "https://example.org:8443/test", "https://fixture@alfa.example.invalid/",
    "https://localhost/", "https://host.local/", "https://host.internal/", "https://127.0.0.1/",
    "https://[::1]/", "https://alfa.example/ bad", "https://alfa.example\\bad", "https://alfa.example/" + "x".repeat(2048),
  ]) assert.throws(() => parse(stream({ ...part, annotations: [{ ...a, url }, b] })), incomplete);
  for (const annotations of [
    [], [b, a], [a, a], [a, { ...b, start_index: a.end_index - 1 }],
    [{ ...a, type: "file_citation" }], [{ ...a, start_index: 0 }], [{ ...a, end_index: a.start_index }],
    [{ ...a, start_index: 20.5 }], [{ ...a, end_index: 999 }], Array(25).fill(a),
  ]) assert.throws(() => parse(stream({ ...part, annotations })), incomplete);
});

test("duplicate host, missing date, stale date or uncertainty cannot clear a web review", () => {
  const duplicate = content();
  duplicate.annotations[1].url = "https://alfa.example/other";
  assert.equal(parse(stream(duplicate)).activity, "uncertain");
  assert.equal(parse(stream(content("ROUTINE|2026-12-15"))).activity, "routine");
  for (const date of ["UNKNOWN", "2026-12-14", "2026-12-17", "2026-02-30"]) {
    assert.equal(parse(stream(content("ROUTINE|" + date))).activity, "uncertain");
  }
  const ballot: PaperVotes = { trend: "long", breakout: "long", reversion: "flat" };
  for (const activity of ["event_risk", "uncertain"] as const) {
    const report = parse(stream(content(activity.toUpperCase() + "|UNKNOWN")));
    assert.equal(report.activity, activity);
    const plan = feedPlan("BTC", now, now, {}, report);
    assert.deepEqual(plan.labels, [{ id: "openai-web", activity }]);
    for (const votes of [undefined, ballot]) {
      const request = scanRequest(plan.labels, votes);
      const ack = "ack=openai-web:" + activity;
      assert.equal(request.parse(ack + "|clear|routine_coverage" + (votes ? "|trend|trend_rule" : "")), null);
      assert.ok(request.parse(ack + "|hold|event_risk"));
      assert.doesNotMatch(request.prompt, /alfa\.example|reports describe/);
    }
  }
  const mixed = scanRequest([{ id: "gdelt", activity: "elevated" }, { id: "openai-web", activity: "routine" }]);
  assert.equal(mixed.parse("ack=gdelt:elevated,openai-web:routine|clear|routine_coverage"), null);
});

test("web evidence binds the local tab, sign-in, symbol, expiry, quote time and current revision", () => {
  let clock = now, identity: object = {};
  const news = createNewsBook(() => clock, key => key === tab ? identity : undefined);
  const report = parse(stream());
  const plan = feedPlan("BTC", now, now, {}, report);
  assert.equal(plan.blocked, "");
  assert.deepEqual(plan.sources, [{ id: "openai-web", hash: report.hash, observedAt: now }]);
  assert.equal(plan.until, now + webLifetime);
  assert.throws(() => news.enable(tab, "openai-web"), { message: "invalid" });
  assert.throws(() => news.check(tab, "BTC", now, plan.wire), { message: "news" });
  assert.throws(() => news.research(tab, report, {}), { message: "expired" });
  assert.throws(() => news.research(tab, { ...report, observedAt: now + 1 }, identity), { message: "expired" });
  news.research(tab, report, identity);
  const saved = news.check(tab, "BTC", now, plan.wire);
  assert.equal(JSON.stringify(saved).includes("alfa.example"), false);
  assert.throws(() => news.check("b".repeat(64), "BTC", now, plan.wire), { message: "news" });
  assert.throws(() => news.check(tab, "ETH", now, plan.wire), changed);
  assert.throws(() => news.check(tab, "BTC", now - 1, plan.wire), changed);
  assert.throws(() => news.check(tab, "BTC", now, plan.wire.replace("routine", "event_risk")), changed);
  assert.throws(() => news.check(tab, "BTC", now, plan.wire.replace(report.hash, tab)), changed);
  news.research(tab, report, identity);
  assert.throws(() => news.check(tab, "BTC", now, plan.wire, saved.revision), changed);
  identity = {};
  assert.throws(() => news.check(tab, "BTC", now, plan.wire), changed);
  news.research(tab, report, identity);
  clock += webLifetime - 1;
  assert.ok(news.check(tab, "BTC", clock, plan.wire));
  clock++;
  assert.throws(() => news.check(tab, "BTC", clock, plan.wire), changed);
  assert.equal(feedPlan("BTC", clock, clock, {}, report).wire, "");
});

test("the local research route rejects arbitrary input and discards responses after a session change", async () => {
  let identity: object | undefined = {};
  let mode = "success";
  let calls = 0;
  const session = (key: string) => key === tab ? identity : undefined;
  const news = createNewsBook(() => now, session);
  const report = parse(stream());
  const handler = researchHandler({ session, async research(key, index, symbol, signal, effort) {
    calls++;
    assert.deepEqual([key, index, symbol, signal.aborted, effort], [tab, 1, "BTC", false, "high"]);
    if (mode === "changed") identity = {};
    if (mode === "wrong") return { ...report, symbol: "ETH" };
    if (mode === "failure") throw Error("private text");
    return report;
  } }, news);
  async function post(headers: Record<string, string> = {}, url = "/__research/BTC/1", method = "POST") {
    const req = {
      url, method, socket: { remoteAddress: "127.0.0.1", localPort: 1420 },
      headers: { host: "127.0.0.1:1420", origin: "http://127.0.0.1:1420", "x-prismatik-tab": tab,
        "x-prismatik-share": "web-research-v1", "x-prismatik-effort": "high", ...headers },
    };
    let body = "";
    const res = Object.assign(new EventEmitter(), { statusCode: 200, setHeader() {}, end(text: string) { body = text; } });
    await handler(req as never, res as never, () => assert.fail("outside research route"));
    return { status: res.statusCode, data: JSON.parse(body) };
  }
  for (const headers of [
    { origin: "https://alfa.example" }, { host: "localhost:1420" }, { "x-prismatik-tab": "bad" },
    { "x-prismatik-share": "" }, { "content-length": "4" }, { "transfer-encoding": "chunked" },
    { "x-prismatik-effort": "unchecked" },
  ] as Record<string, string>[]) assert.equal((await post(headers)).status, 403);
  for (const route of ["BTC/01", "ZZZ/1", "BTC/1?prompt=other", "BTC/1/extra"]) {
    assert.equal((await post({}, "/__research/" + route)).status, 403);
  }
  assert.equal((await post({}, undefined, "GET")).status, 403);
  assert.equal((await post({ "x-prismatik-tab": "b".repeat(64) })).data.error, "expired");
  assert.equal(calls, 0);
  const wire = feedPlan("BTC", now, now, {}, report).wire;
  for (const [behavior, error] of [["changed", "expired"], ["wrong", "incomplete"], ["failure", "unavailable"]]) {
    mode = behavior;
    assert.deepEqual((await post()).data, { error });
    assert.throws(() => news.check(tab, "BTC", now, wire));
  }
  mode = "success";
  assert.deepEqual((await post()).data, report);
  assert.ok(news.check(tab, "BTC", now, wire));
  assert.equal(calls, 4);
});
