// Reference calendar for US equity *core* hours only. This is not a live
// exchange-status feed or a claim about the completeness of extended hours.
// https://www.nyse.com/trade/hours-calendars (2026–2028)
const holidays = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19",
  "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25",
]);
const earlyCloses = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);
const day = 86_400_000;
const open = 9 * 60 + 30;
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

// Encode the local date as a day number, never an assumed fixed UTC offset.
// Consecutive local dates stay adjacent even on 23- and 25-hour weekends.
function local(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2026, 0) || ms >= Date.UTC(2029, 0, 2)) return null;
  const fields = Object.fromEntries(eastern.formatToParts(ms).map(p => [p.type, Number(p.value)]));
  if (fields.year < 2026 || fields.year > 2028) return null;
  return {
    date: Date.UTC(fields.year, fields.month - 1, fields.day) / day,
    minute: fields.hour * 60 + fields.minute,
  };
}

function close(date: number) {
  const d = new Date(date * day);
  const key = d.toISOString().slice(0, 10);
  return d.getUTCDay() === 0 || d.getUTCDay() === 6 || holidays.has(key)
    ? 0 : earlyCloses.has(key) ? 13 * 60 : 16 * 60;
}

/** For a missing observation only. Never substitute a schedule for a quote. */
export function coreSession(now: number): "open" | "closed" | "unknown" {
  const current = local(now);
  if (!current) return "unknown";
  return current.minute >= open && current.minute < close(current.date) ? "open" : "closed";
}

/** Bar starts are in Unix seconds. Keep actual pre/post-market bars. Bridge
 * only across consecutive trading dates with no uncovered core minutes.
 * A 09:00 hourly bucket spans the open. A 10:00 first bucket misses it. */
export function scheduledStockBreak(previous: number, current: number, interval: number): boolean {
  if (![1, 5, 15, 60].includes(interval) || current <= previous || current - previous > 8 * 86400) return false;
  const step = interval * 60;
  // Accept clock-hour or 09:30-aligned hourly buckets, never a shifted grid.
  if (previous % step !== current % step || (current % step !== 0 &&
      !(interval === 60 && current % step === 1800))) return false;
  const from = local(previous * 1000);
  const to = local(current * 1000);
  if (!from || !to || to.date <= from.date || !close(to.date) || to.minute > open) return false;
  const end = close(from.date);
  if (!end || from.minute + interval < end) return false;
  for (let date = from.date + 1; date < to.date; date++) {
    if (close(date)) return false;
  }
  return true;
}
