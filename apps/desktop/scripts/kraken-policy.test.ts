import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { krakenReviews, krakenStatus, standingUntil } from "../kraken-review.ts";

// Drive only the policy store in a new private test directory. No binary is launched.
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "prismatik-review-test-"));
  t.after(() => rm(root, { recursive:true, force:true }));
  let now = Date.parse("2026-11-11T12:00:00Z");
  const open = () => krakenReviews(root, {}, () => now);
  const status = async () => krakenStatus(await open().current(), now);
  return { root, open, status, advance(ms:number) { now += ms; } };
}

test("reopening a local review never extends it, including at the exact cutoff", async t => {
  const { open, status, advance, root } = await fixture(t);
  assert.equal((await status()).state, "missing");
  await assert.rejects(open().approve(4, 0));
  const grant = await open().approve(24, 0);
  assert.equal(grant.until - grant.from, 86_400_000);
  const policy = (await open().current()).policy!;
  const original = await readFile(policy, "utf8");
  const row = JSON.parse(original);
  assert.equal(row.retention, "metadata_only");
  assert.equal(row.redistribution, "prohibited");
  advance(86_399_999);
  assert.deepEqual(await status(), grant);
  await assert.rejects(open().approve(24, grant.until));
  advance(1);
  assert.equal((await status()).state, "expired");
  assert.equal((await status()).state, "expired");
  await assert.rejects(open().approve(24, 0));
  const next = await open().approve(24, grant.until);
  assert.equal(next.from, grant.until);
  assert.equal(await readFile(policy, "utf8"), original);
  assert.equal((await readdir(join(root, "reviews"))).length, 2);
});

test("standing permission survives restarts and revocation cannot resurrect the earlier grant", async t => {
  const { open, status, advance } = await fixture(t);
  const grant = await open().approve(24, 0);
  advance(5000);
  const standing = await open().approve("standing", grant.until);
  const path = (await open().current()).policy!;
  assert.equal(standing.standing, true);
  assert.equal(standing.until, standingUntil);
  await assert.rejects(open().approve("standing", grant.until));
  await assert.rejects(open().revoke(grant.from));
  advance(5000);
  assert.deepEqual(await status(), standing);
  await open().revoke(standing.from);
  await assert.rejects(readFile(path), {code:"ENOENT"});
  assert.equal((await status()).state, "missing");
  advance(86_400_000);
  assert.equal((await status()).state, "missing");
  assert.equal((await open().approve(24, 0)).standing, false);
});

test("a current external policy cannot be replaced or revoked via a local review", async t => {
  const { open } = await fixture(t);
  const current = await open().approve(24, 0);
  const external = await open().current();
  const reader = krakenReviews(join(external.store!, "nested"), {policy:external.policy, store:external.store}, () => current.from + 500);
  await assert.rejects(reader.approve("standing", current.until));
  await assert.rejects(reader.revoke(current.from));
});

