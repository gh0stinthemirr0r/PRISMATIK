// This browser-safe module is the complete vocabulary shared with the local
// connector. The vote-only comparison has exactly eight possible prompts.
type Vote = "long" | "flat";
export type PaperVotes = Readonly<{ trend: Vote; breakout: Vote; reversion: Vote }>;
export const paperReasons = Object.freeze({
  trend_rule: "Use the moving-average rule’s vote for this paper comparison.",
  breakout_rule: "Use the range breakout rule’s vote for this paper comparison.",
  reversion_rule: "Use the mean-reversion rule’s vote for this paper comparison.",
  unanimous: "All three rules returned the same vote.",
  majority: "Two of the three rules returned the same vote.",
  split_vote: "The rules disagree. Leave the paper decision open.",
  insufficient_context: "The votes alone do not justify choosing a rule.",
});
export type PaperRationale = keyof typeof paperReasons;
export type PaperChoice = keyof PaperVotes | "consensus" | "abstain";
export type PaperDecision = {
  choice: PaperChoice;
  rationale: PaperRationale;
  model: string;
  promptHash: string;
  responseHash: string;
};
export type PaperRecommend = (
  tabNonce: string, modelIndex: number, votes: PaperVotes, signal: AbortSignal,
  effort?: import("./modelChoice.ts").Effort,
) => Promise<PaperDecision>;
export type NewsLabel = {
  id: string;
  activity: "quiet" | "present" | "below_prior" | "above_prior" | "elevated" | "new_period" | "unchanged" | "baseline" | "event_risk" | "uncertain" | "routine";
};
export type NewsScan = {
  verdict: "clear" | "hold";
  rationale: "routine_coverage" | "mixed_activity" | "event_risk" | "insufficient_context";
  model: string;
  promptHash: string;
  responseHash: string;
  decision?: PaperDecision;
};
export type ScanNews = (
  tab: string, index: number, labels: NewsLabel[], votes: PaperVotes | undefined, signal: AbortSignal,
  effort?: import("./modelChoice.ts").Effort,
) => Promise<NewsScan>;

function vote(input: PaperVotes, key: keyof PaperVotes): Vote {
  const item = Object.getOwnPropertyDescriptor(input, key);
  if (!item?.enumerable || (item.value !== "long" && item.value !== "flat")) {
    throw new Error("Invalid rule vote");
  }
  return item.value;
}

// Bind the response grammar to the same immutable primitives used in the preview.
// Never interpolate an object, custom string conversion or caller-supplied label.
function paperBallot(input: PaperVotes) {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== 3) throw new Error("Invalid paper votes");
  const trend = vote(input, "trend");
  const breakout = vote(input, "breakout");
  const reversion = vote(input, "reversion");
  const unanimous = trend === breakout && trend === reversion;
  const options: Array<[PaperChoice, PaperRationale]> = [
    ["trend", "trend_rule"],
    ["breakout", "breakout_rule"],
    ["reversion", "reversion_rule"],
    ["consensus", unanimous ? "unanimous" : "majority"],
    ["abstain", "insufficient_context"],
  ];
  if (!unanimous) options.push(["abstain", "split_vote"]);
  return { line: "trend=" + trend + " breakout=" + breakout + " reversion=" + reversion, options };
}

export function paperRequest(input: PaperVotes) {
  const { line, options } = paperBallot(input);
  const prompt = [
    "Review three anonymous rule votes for a supervised paper simulation.",
    "Choose a single rule to compare, the majority consensus, or abstain if there is insufficient context.",
    "The labels long and flat are hypothetical rule outputs. No orders, forecasts, confidence or advice.",
    line,
    "Return exactly one of these lines, with no other text or formatting.",
    ...options.map(pair => pair.join("|")),
  ].join("\n");
  return {
    prompt,
    parse(text: string) {
      const match = options.find(pair => pair.join("|") === text);
      return match ? {choice: match[0], rationale: match[1]} : null;
    },
  };
}

export function paperPrompt(votes: PaperVotes): string {
  return paperRequest(votes).prompt;
}

const gdelt = ["gdelt", "gdelt-us-stocks", "gdelt-us-jobs", "gdelt-us-prices",
  "gdelt-us-energy", "gdelt-us-trade", "gdelt-us-tech", "gdelt-us-weather"];
const finnhub = ["finnhub-news", "finnhub-crypto"];
const releases = ["bls-cpi", "sec-filings"];

function validActivity(id: string, activity: unknown): activity is NewsLabel["activity"] {
  if (id==="openai-web") return activity==="routine"||activity==="event_risk"||activity==="uncertain";
  if (gdelt.includes(id)) return activity === "quiet" || activity === "present" ||
    activity === "below_prior" || activity === "above_prior" || activity === "elevated";
  if (finnhub.includes(id)) return activity === "quiet" || activity === "present";
  return releases.includes(id) && (activity === "new_period" || activity === "unchanged" || activity === "baseline");
}

// Reject sparse arrays, accessors, duplicate providers, inherited values and
// unknown fields without invoking any caller-supplied conversion or iterator.
function acknowledgment(labels: NewsLabel[]) {
  const invalid = () => new Error("Invalid news labels");
  if (!Array.isArray(labels) || Object.getPrototypeOf(labels) !== Array.prototype) throw invalid();
  const count = Object.getOwnPropertyDescriptor(labels, "length")?.value;
  if (!Number.isSafeInteger(count) || count < 1 || count > gdelt.length + finnhub.length + releases.length ||
      Reflect.ownKeys(labels).length !== count + 1) throw invalid();
  const seen = new Set<string>();
  const codes: string[] = [];
  let event = false;
  for (let i = 0; i < count; i++) {
    const item = Object.getOwnPropertyDescriptor(labels, i);
    const label = item?.value;
    if (!item?.enumerable || !label || typeof label !== "object" ||
        Object.getPrototypeOf(label) !== Object.prototype || Reflect.ownKeys(label).length !== 2) throw invalid();
    const source = Object.getOwnPropertyDescriptor(label, "id");
    const state = Object.getOwnPropertyDescriptor(label, "activity");
    if (!source?.enumerable || !state?.enumerable || typeof source.value !== "string" ||
        seen.has(source.value) || !validActivity(source.value, state.value)) throw invalid();
    seen.add(source.value);
    codes.push(source.value + ":" + state.value);
    event ||= state.value === "elevated" || state.value === "new_period" ||
      state.value==="event_risk" || state.value==="uncertain";
  }
  return { ack: "ack=" + codes.join(","), event };
}

type Selection = Pick<NewsScan, "verdict" | "rationale"> & {
  decision?: Pick<PaperDecision, "choice" | "rationale">;
};

// One exact response covers every supplied source and, only in AI mode,
// the ballot. The grammar itself prohibits clearance for high activity or
// a new period, even if the model ignores that instruction.
export function scanRequest(labels: NewsLabel[], votes?: PaperVotes) {
  const { ack, event } = acknowledgment(labels);
  const ballot = votes === undefined ? undefined : paperBallot(votes);
  const options = new Map<string, Selection>();
  for (const rationale of ["event_risk", "insufficient_context"] as const) {
    options.set(ack + "|hold|" + rationale, { verdict: "hold", rationale });
  }
  if (!event) {
    for (const rationale of ["routine_coverage", "mixed_activity"] as const) {
      const clear = { verdict: "clear", rationale } as const;
      const prefix = ack + "|clear|" + rationale;
      if (!ballot) options.set(prefix, clear);
      else for (const [choice, reason] of ballot.options) {
        if (choice !== "abstain") {
          options.set(prefix + "|" + choice + "|" + reason, { ...clear, decision: { choice, rationale: reason } });
        }
      }
    }
  }
  const prompt = [
    "Review the supplied activity codes for a supervised paper simulation. Check every source for event risk.",
    "Only these sources were observed. Treat missing coverage as unknown. A baseline means the period change is unknown.",
    "GDELT compares a completed 15-minute topic share to the pooled prior share. Quiet means zero, below_prior is positive but lower, present is equal, above_prior is higher and elevated is at least double.",
    "Finnhub quiet or present describes zero or positive article counts in the last complete hour. CPI and SEC compare reporting periods, not publication times.",
    "Check for unusual breadth across topics or conflicting coverage. Different time windows can disagree. Overlapping topics are not independent confirmations.",
    "Never infer price direction, sentiment or safety from coverage. No orders, predictions or advice.",
    "Hold for event risk, always including elevated activity or a new_period. Hold for insufficient context or abstention.",
    "An openai-web label is a separate cited research assessment. Hold for event_risk or uncertain. Routine cannot overrule risk elsewhere.",
    "Only clear routine coverage or mixed activity with sufficient context and no event risk.",
    "Acknowledge every code in the order shown.",
    ack,
    ...(ballot ? [
      "Only when clear, choose one hypothetical rule or the majority consensus using these anonymous votes alone.",
      ballot.line,
    ] : []),
    "Return exactly one of these lines, with no other text or formatting.",
    ...options.keys(),
  ].join("\n");
  return {
    prompt,
    parse(text: string): Selection | null {
      const value = options.get(text);
      if (!value) return null;
      return value.decision ? { ...value, decision: { ...value.decision } } : { ...value };
    },
  };
}
