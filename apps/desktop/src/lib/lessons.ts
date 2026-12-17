import type { StrategyResult } from "./strategy.ts";

export type RuleId = StrategyResult["id"];
export const descriptions: Record<RuleId,string> = {
  hold: "A benchmark holds through each eligible stretch and resets at gaps.",
  trend: "An SMA trend rule is long only when the 5-bar average exceeds the 20-bar average. Both include the latest completed close.",
  breakout: "A breakout rule enters above the prior 20 highs and exits below the prior 10 lows, comparing completed closes.",
  reversion: "A mean reversion rule enters more than 1.5 population standard deviations below the 20-bar mean and exits at or above that mean. The window includes the completed close.",
};
export const questions = [
  ["Explain the logic", "Explain the mechanics and one condition that changes the hypothetical position."],
  ["Challenge this rule", "Identify two ways this rule can mislead a researcher and one out-of-sample test for each."],
  ["Audit the costs", "Explain how turnover and trading costs can change the comparison with a holding benchmark, including the effect of a forced final exit."],
] as const;

// Only this fixed vocabulary is shared with the server. No prices, account
// context, positions, symbols, research text or free-form instructions.
export function lesson(rule: RuleId, question: number) {
  if (typeof rule !== "string" || !Object.hasOwn(descriptions,rule) ||
      !Number.isInteger(question) || question < 0 || question >= questions.length) {
    throw new Error("Unknown lesson");
  }
  return [descriptions[rule],
    "The historical study applies rules at the next open, charges both sides, resets at gaps and closes out at the end.",
    questions[question][1],
    "Write at most 140 words in plain text for a student. No forecasts, market claims, probabilities, trade instructions or personal advice."
  ].join(" ");
}
export type AssistantState = "off"|"pending"|"connected"|"expired"|"failed"|"declined"|"offline"|"unavailable";
export type AssistantStatus = {
  state:AssistantState; registered?:boolean; models?:string[]; expires?:number;
  reasoning?:import("./modelChoice.ts").ReasoningOptions[];
};
