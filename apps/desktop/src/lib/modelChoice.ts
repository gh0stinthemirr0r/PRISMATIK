import type { AssistantStatus } from "./lessons.ts";

// Recognized Responses API vocabulary, never a list of inferred capabilities.
export const effortNames = {
  default: "Model default", none: "None", minimal: "Minimal", low: "Low",
  medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum",
} as const;
export type Effort = keyof typeof effortNames;
type Level = Exclude<Effort, "default">;
export type ReasoningOptions = { levels: Level[]; preferred?: Level };
export type ModelTask = "brief" | "lesson" | "paper" | "analysis";

function isLevel(value: unknown): value is Level {
  return typeof value === "string" && value !== "default" && Object.hasOwn(effortNames, value);
}

// Optional account metadata. Discard unknown levels and all provider prose.
// Never infer support from a model name or a default alone.
export function reasoningOptions(model: unknown): ReasoningOptions | undefined {
  if (!model || typeof model !== "object" || !("supported_reasoning_levels" in model)) return;
  const presets = model.supported_reasoning_levels;
  if (!Array.isArray(presets) || presets.length > 32) return;
  const levels: Level[] = [];
  for (const preset of presets) {
    const value = preset?.effort;
    if (isLevel(value) && !levels.includes(value)) levels.push(value);
  }
  if (!levels.length) return;
  const value = "default_reasoning_level" in model ? model.default_reasoning_level : undefined;
  return isLevel(value) && levels.includes(value) ? { levels, preferred: value } : { levels };
}

export function readEffort(header: unknown): Effort | null {
  return header === undefined ? "default" : isLevel(header) ? header : null;
}
export function effortHeaders(effort: Effort): Record<string, string> {
  if (effort === "default") return {};
  if (!isLevel(effort)) throw new Error("models");
  return { "X-Prismatik-Effort": effort };
}
export function supported(options: ReasoningOptions | undefined, effort: unknown): effort is Effort {
  return effort === "default" || isLevel(effort) && !!options?.levels.includes(effort);
}

const targets = {
  brief: ["low", "A short briefing favors a quick response."],
  paper: ["low", "A short scan needs time for you to review the quote."],
  lesson: ["medium", "Allow time to explain assumptions and costs."],
  analysis: ["high", "Allow more time to compare sources and check evidence."],
} as const;

// Advisory only. Preserve account order as the tie-breaker. No identity,
// prompts, market data or model names enter the recommendation.
export function recommendation(status: AssistantStatus, task: ModelTask) {
  if (status.state !== "connected" || !status.models?.length) return;
  const [effort, reason] = targets[task];
  const model = status.models.findIndex((_, index) => supported(status.reasoning?.[index], effort));
  if (model >= 0) return { model, effort, reason };
  return { model: 0, effort: "default" as const, reason: "Use the first model on this account with its own default." };
}

export function retainSelection(previous: AssistantStatus, next: AssistantStatus, model: number, effort: Effort) {
  return next.state === "connected" && previous.state === "connected" && previous.expires === next.expires &&
    !!next.models?.[model] && next.models[model] === previous.models?.[model] && supported(next.reasoning?.[model], effort);
}
