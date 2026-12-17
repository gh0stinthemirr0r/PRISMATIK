import assert from "node:assert/strict";
import { test } from "node:test";
import { clockFormatter, clockKey, clockPreference, shownZone, type ClockMode } from "../../../packages/ui/src/workspaceClock.ts";

test("follows device time by default and keeps UTC at midnight on a 24-hour clock", () => {
  const ms = Date.parse("2026-04-12T00:00:00Z");
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.deepEqual(clockFormatter()(ms), clockFormatter(device)(ms));
  assert.deepEqual(clockFormatter("UTC")(ms), {
    time: "00:00:00", abbreviation: "UTC", zone: "UTC", offset: "UTC+00:00",
  });
  const nepal = clockFormatter("Asia/Kathmandu")(ms);
  assert.equal(nepal.offset, "UTC+05:45");
  assert.equal(nepal.time, "05:45:00");
});

test("the same Pacific formatter updates time, abbreviation and offset through both DST boundaries", () => {
  const pacific = clockFormatter("America/Los_Angeles");
  for (const [date, time, abbreviation, offset] of [
    ["2026-03-08T09:59:59Z", "01:59:59", "PST", "UTC-08:00"],
    ["2026-03-08T10:00:00Z", "03:00:00", "PDT", "UTC-07:00"],
    ["2026-11-01T08:59:59Z", "01:59:59", "PDT", "UTC-07:00"],
    ["2026-11-01T09:00:00Z", "01:00:00", "PST", "UTC-08:00"],
  ]) {
    assert.deepEqual(pacific(Date.parse(date)), { time, abbreviation, zone: "America/Los_Angeles", offset });
  }
});

test("alternates at shared five-second boundaries even after missed ticks", () => {
  for (const at of [0, 4999, 5000, 9999, 10000, 24 * 3600_000 + 5000]) {
    assert.equal(shownZone("utc", at), "utc");
    assert.equal(shownZone("local", at), "local");
    assert.equal(shownZone("alternate", at), [0, 4999, 10000].includes(at) ? "local" : "utc");
  }
});

test("syncs modes across tabs, respects removal and cleans up listeners", () => {
  const values = new Map([[clockKey, "invalid"]]);
  const tab = () => Object.assign(new EventTarget(), {
    localStorage: {
      getItem(key: string) { return values.get(key) ?? null; },
      setItem(key: string, value: string) { values.set(key, value); },
    },
  }) as unknown as Window;
  const first = tab(), second = tab();
  const a: ClockMode[] = [], b: ClockMode[] = [];
  const one = clockPreference(first, value => a.push(value));
  one.select("alternate");
  assert.deepEqual(a, ["local", "alternate"]);
  const two = clockPreference(second, value => b.push(value));
  const change = (key: string | null) => second.dispatchEvent(Object.assign(new Event("storage"), { key }));
  one.select("utc");
  change("other");
  assert.deepEqual(b, ["alternate"]);
  change(clockKey);
  values.clear();
  change(null);
  two.destroy();
  one.select("alternate");
  change(clockKey);
  assert.deepEqual(b, ["alternate", "utc", "local"]);
  one.destroy();
});

test("storage denial leaves manual mode selection usable", () => {
  const host = Object.defineProperty(new EventTarget(), "localStorage", {
    get() { throw new Error("Storage blocked"); },
  }) as unknown as Window;
  const seen: ClockMode[] = [];
  const state = clockPreference(host, value => seen.push(value));
  state.select("utc");
  state.select("local");
  state.destroy();
  assert.deepEqual(seen, ["utc", "local"]);
});
