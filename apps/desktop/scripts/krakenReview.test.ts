import assert from "node:assert/strict";
import { test } from "node:test";
import { marketPreferences } from "../src/lib/feed.ts";
import {
  changeKraken, inspectKraken, readKrakenStatus, reviewAllowed, reviewLabel, reviewState, type KrakenStatus,
} from "../src/lib/krakenReview.ts";

const now = Date.now();
const day = 86_400_000;
const missing: KrakenStatus = {
  state:"missing", built:true, store:false, from:0, until:0, managed:false, standing:false,
};
const timed: KrakenStatus = {
  ...missing, state:"configured", store:true, managed:true, from:now - 100, until:now - 100 + day,
};
const standing = { ...timed, from:now, until:Date.parse("9999-12-31T23:59:59Z"), standing:true };
const revoked = { ...missing, managed:true, store:true };
const signal = new AbortController().signal;

function local(...replies: (KrakenStatus | number)[]) {
  const calls: Headers[] = [];
  const request = async (path:string, init:RequestInit) => {
    assert.equal(path, "/__market/setup/kraken");
    assert.equal(init.credentials, "omit");
    assert.equal(init.method, "POST");
    assert.equal(init.body, undefined);
    calls.push(new Headers(init.headers));
    const reply = replies.shift();
    assert.ok(reply);
    return typeof reply === "number" ? Response.json({ error:"policy" }, { status:reply }) : Response.json(reply);
  };
  return { calls, request };
}

test("a diagnostic is local and never renews an expired or missing policy", async () => {
  const expired: KrakenStatus = { ...timed, state:"expired", from:now - day, until:now };
  const stub = local(missing, expired, revoked);
  for (const status of [missing, expired, revoked]) assert.deepEqual(await inspectKraken(signal, stub.request), status);
  assert.deepEqual(stub.calls.map(h => Object.fromEntries(h)), Array(3).fill({ "x-prismatik-desk":"1" }));
  assert.equal(reviewState(timed, timed.until - 1), "configured");
  assert.equal(reviewState(timed, timed.until), "expired");
  assert.equal(reviewLabel(standing, now), "Approved until revoked");
  assert.equal(reviewLabel(revoked, now), "Permission revoked");
});

test("invalid diagnostics cannot present a permission or authorize a change", () => {
  for (const row of [
    null, {}, { ...missing, until:12 }, { ...timed, from:timed.until }, { ...timed, managed:"true" },
    { ...timed, state:"unknown" }, { ...timed, built:1 }, { ...timed, until:NaN },
    { ...timed, standing:true }, { ...standing, managed:false }, { ...standing, standing:false },
  ]) assert.equal(readKrakenStatus(row), null);
  for (const row of [missing, timed, standing, revoked]) assert.deepEqual(readKrakenStatus(row), row);
});

test("only a separately confirmed eligible review can change access", async () => {
  const stub = local();
  await assert.rejects(changeKraken(missing, "approved-standing", false, signal, stub.request), /denied/);
  await assert.rejects(changeKraken(standing, "revoke", false, signal, stub.request), /denied/);
  await assert.rejects(changeKraken(missing, "approved-24h", true, AbortSignal.abort(), stub.request), { name:"AbortError" });
  for (const status of [
    { ...timed, managed:false }, { ...missing, state:"invalid" as const }, { ...timed, state:"early" as const, managed:false },
  ]) {
    for (const action of ["approved-24h", "approved-standing", "revoke"] as const) {
      assert.equal(reviewAllowed(status, action, now), false);
      await assert.rejects(changeKraken(status, action, true, signal, stub.request), /denied/);
    }
  }
  assert.equal(reviewAllowed(timed, "approved-24h", now), false);
  assert.equal(reviewAllowed(standing, "approved-standing", now), false);
  assert.equal(stub.calls.length, 0);
});

test("approval binds previous expiry, revocation binds previous start, then independently rechecks", async () => {
  const expired: KrakenStatus = { ...timed, state:"expired", from:now - day - 1000, until:now - 1000 };
  for (const [prior, action, revision, result] of [
    [missing, "approved-24h", 0, timed],
    [expired, "approved-24h", expired.until, timed],
    [timed, "approved-standing", timed.until, standing],
    [standing, "revoke", standing.from, revoked],
  ] as const) {
    const stub = local(result, result);
    assert.deepEqual(await changeKraken(prior, action, true, signal, stub.request), result);
    assert.equal(stub.calls.length, 2);
    assert.match(stub.calls[0].get("x-prismatik-tab")!, /^[a-f0-9]{64}$/);
    assert.equal(stub.calls[0].get("x-prismatik-kraken"), action);
    assert.equal(stub.calls[0].get("x-prismatik-revision"), String(revision));
    assert.deepEqual(Object.fromEntries(stub.calls[1]), { "x-prismatik-desk":"1" });
  }
});

test("a conflict, wrong duration or changed revision never silently retries", async () => {
  const conflict = local(409);
  await assert.rejects(changeKraken(missing, "approved-24h", true, signal, conflict.request), /unavailable/);
  assert.equal(conflict.calls.length, 1);
  for (const result of [local(timed, revoked), local(standing, standing), local(timed, { ...timed, until:timed.until - 1 })]) {
    await assert.rejects(changeKraken(missing, "approved-24h", true, signal, result.request), /changed/);
    assert.equal(result.calls.length, 2);
  }
});

test("market switches persist only explicit boolean choices and retain a tab fallback", () => {
  function storage() {
    const rows = new Map<string,string>();
    return { rows, getItem:(key:string) => rows.get(key) ?? null, setItem:(key:string,v:string) => { rows.set(key,v); } };
  }
  const local = storage(), tab = storage();
  const prefs = marketPreferences(() => local, () => tab);
  assert.equal(prefs.read("crypto"), true);
  assert.equal(prefs.read("stocks"), false);
  tab.setItem("prismatik:feed:stocks", "true");
  assert.equal(prefs.read("stocks"), true);
  assert.equal(local.rows.size, 0);
  assert.equal(prefs.save("crypto", false), true);
  assert.equal(prefs.save("stocks", true), true);
  assert.deepEqual([...local.rows.entries()], [["prismatik:feed:crypto","false"], ["prismatik:feed:stocks","true"]]);
  const restarted = marketPreferences(() => local, () => storage());
  assert.equal(restarted.read("crypto"), false);
  assert.equal(restarted.read("stocks"), true);
  local.setItem("prismatik:feed:crypto", "unrecognized");
  assert.equal(restarted.read("crypto"), false);
  const denied = () => { throw Error("Storage disabled"); };
  const fallback = marketPreferences(denied, () => tab);
  assert.equal(fallback.save("stocks", false), false);
  assert.equal(fallback.read("stocks"), false);
  assert.equal(marketPreferences(denied, denied).save("crypto", false), false);
});
