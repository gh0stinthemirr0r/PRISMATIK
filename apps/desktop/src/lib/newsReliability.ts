// The caller supplies one symbol, one horizon and only resolved historical
// outcomes. A prior return must have been available at observation time.
// "confirmed" records another feed family's activity in the preceding hour.
export type ReliabilityObservation = {
  observedAt: number;
  resolvedAt: number;
  move: number;
  before?: number;
  confirmed: boolean;
};
export const minimumHistory = 20;
export const minimumTests = 20;
type Case = { observedAt: number; resolvedAt: number; feed: number; price: number; hit: number };
type Group = { n: number; hits: number };
const group = (): Group => ({ n: 0, hits: 0 });
const methods = ["feed", "overall", "price"] as const;
type Method = typeof methods[number];
type Comparison = { mean: number; brier: number };
const score = (): Comparison => ({ mean: 0, brier: 0 });
const emptySample = () => ({
  n: 0, hits: 0, lastResolved: 0,
  scores: { feed: score(), overall: score(), price: score() },
});

// The return is in percentage points. Allow only the rounding error of
// subtracting one from a price ratio and multiplying by 100 near the cutoff.
const large = (n: number) => Number(Math.abs(n) + 200 * Number.EPSILON >= 0.5);
const validMove = (n: number) => Number.isFinite(n) && n >= -100;
const date = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 8_640_000_000_000_000;
const frequency = (g: Group) => (g.hits + 1) / (g.n + 2);

function result(sample: ReturnType<typeof emptySample>) {
  if (sample.n < minimumTests) return null;
  const { n, hits, lastResolved } = sample;
  // Descriptive Wilson interval on the realized event frequency only.
  const rate = hits / n;
  const z = 1.959963984540054;
  const center = (hits + z * z / 2) / (n + z * z);
  const radius = z * Math.sqrt(hits * (1 - rate) + z * z / 4) / (n + z * z);
  const average = (id: Method) => ({
    mean: sample.scores[id].mean / n,
    brier: sample.scores[id].brier / n,
  });
  return {
    rate, low: Math.max(0, center - radius), high: Math.min(1, center + radius),
    n, hits, lastResolved,
    scores: { feed: average("feed"), overall: average("overall"), price: average("price") },
  };
}

export function newsReliability(observations: readonly ReliabilityObservation[], horizon: number) {
  const duration = horizon * 60_000;
  if (!Number.isSafeInteger(horizon) || !date(duration) || !Array.isArray(observations) ||
      observations.some(o => !o || !date(o.observedAt) || !date(o.resolvedAt) ||
        o.resolvedAt - o.observedAt < duration || !validMove(o.move) ||
        (o.before !== undefined && !validMove(o.before)) || typeof o.confirmed !== "boolean")) {
    return { status: "invalid", reason: "Check the event times, horizon and signed returns." } as const;
  }
  const cases: Case[] = [];
  let missing = 0, overlap = 0, previous = 0;
  for (const row of [...observations].sort((a, b) => a.observedAt - b.observedAt)) {
    if (row.observedAt === previous) {
      return { status: "invalid", reason: "More than one event shares an observation time." } as const;
    }
    previous = row.observedAt;
    if (row.before === undefined) { missing++; continue; }
    if (cases.length && row.observedAt - cases[cases.length - 1].observedAt < duration) {
      overlap++;
      continue;
    }
    cases.push({
      observedAt: row.observedAt, resolvedAt: row.resolvedAt, hit: large(row.move),
      feed: Number(row.confirmed), price: large(row.before),
    });
  }

  const feed = [group(), group()], price = [group(), group()], overall = group();
  const training = () => ({
    one: feed[0].n, multiple: feed[1].n, small: price[0].n, large: price[1].n, n: overall.n,
  });
  const all = emptySample(), multiple = emptySample(), one = emptySample();
  let split: { at: number; training: ReturnType<typeof training> } | null = null;
  // Separate clocks matter when several older outcomes arrive together or
  // out of order. A result received at the next event is still too late.
  const byResolution = [...cases].sort((a, b) => a.resolvedAt - b.resolvedAt);
  let known = 0;
  for (const row of cases) {
    while (known < byResolution.length && byResolution[known].resolvedAt < row.observedAt) {
      const prior = byResolution[known++];
      for (const g of [feed[prior.feed], price[prior.price], overall]) {
        g.n++;
        g.hits += prior.hit;
      }
    }
    if ([...feed, ...price].some(g => g.n < minimumHistory)) continue;
    split ??= { at: row.observedAt, training: training() };
    const estimates = {
      feed: frequency(feed[row.feed]), overall: frequency(overall), price: frequency(price[row.price]),
    };
    for (const s of [all, row.feed ? multiple : one]) {
      s.n++;
      s.hits += row.hit;
      s.lastResolved = Math.max(s.lastResolved, row.resolvedAt);
      for (const id of methods) {
        s.scores[id].mean += estimates[id];
        s.scores[id].brier += (estimates[id] - row.hit) ** 2;
      }
    }
  }
  const progress = {
    split, training: split?.training ?? training(), matched: cases.length, missing, overlap,
    counts: { all: all.n, one: one.n, multiple: multiple.n },
  };
  const total = result(all);
  if (!total || !split) return { status: "insufficient", ...progress } as const;
  return {
    status: "ready", ...progress, split,
    samples: { all: total, multiple: result(multiple), one: result(one) },
  } as const;
}
