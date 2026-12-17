import type { PaperRule, PaperSignal } from "./paperSignal.ts";
import type { PaperDecision, PaperVotes } from "./paperAI.ts";
import type { PerformanceRow } from "./paperPerformance.ts";
import type { ScanLimits } from "./scanner.ts";
import { instruments } from "./markets.ts";

export type PaperSource = "logic" | "openai";
export type PaperSide = "buy" | "sell";
export type PaperReceipt = {
  id:string; symbol:string; side:PaperSide; at:number;
  status:"filled"|"declined"|"rejected"; reason:string;
  quantity:number; priceMicros:number; feeCents:number; amountCents:number; realizedCents:number;
  evidence:string; tickerHash:string; barsHash:string;
  observedAt:number; barEnd:number; expiresAt:number; budgetCents:number;
  source:PaperSource; rule:PaperRule; interval:number; decision?:PaperDecision; alternativeMicros?:number;
  news?:import("./newsGate.ts").NewsEvidence;
  scan?:ScanLimits & {votes:number};
};
export type PaperPosition = {symbol:string; quantity:number; priceMicros:number; costCents:number};
export type PaperAccount = {
  risk?:import("./paperRisk.ts").PaperRisk;
  cashCents:number; realizedCents:number; feesCents:number; positions:PaperPosition[];
  history:PaperReceipt[]; count:number; root:string;
};
export type PaperProjection = PaperAccount & {receipt?:PaperReceipt;duplicate?:boolean;performance?:PerformanceRow[]};
export type PerformanceReport = PaperAccount & {performance:PerformanceRow[]};
export type Review = {token:string; preview:PaperReceipt; signal:PaperSignal; decision?:PaperDecision};
export type Proposal = {review?:Review;decision?:PaperDecision; reason:string};
export const paperNames:Record<PaperRule,string> = {
  trend:"SMA trend", breakout:"Breakout", reversion:"Mean reversion", consensus:"Majority vote"
};
export function votesFor(signal:PaperSignal):PaperVotes {
  const rows=signal.rows;
  if(signal.status!=="ready" || rows.length!==3) throw new Error("No eligible window");
  return {trend:rows.find(r=>r.id==="trend")!.state,breakout:rows.find(r=>r.id==="breakout")!.state,
    reversion:rows.find(r=>r.id==="reversion")!.state};
}
export function quantityFor(symbol:string, units:number){
  const crypto=instruments.some(i=>i.symbol===symbol && i.market==="crypto");
  return (units/(crypto?1e8:1)).toLocaleString("en-US",{maximumFractionDigits:crypto?8:0});
}
export const dollars=(cents:number)=> (cents/100).toLocaleString("en-US",{style:"currency",currency:"USD"});
export const fillPrice=(micros:number)=> (micros/1e6).toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:6});
export const paperErrors:Record<string,string>={
  missing:"Build the local paper engine with cargo build --locked -p prismatik-application --bin paper_desk.",
  unavailable:"The paper engine is unavailable. Check the local server and reload the account.",
  offline:"Offline mode prevents paper recommendations.",
  busy:"Another request is in progress. Check the account before trying again.",
  risk:"Scanner limits prevented this order. Check the budget, position count, open cost and votes.",
  invalid:"The request could not be validated. Refresh the desk.",
  conflict:"The account changed. Refresh it and review a new proposal.",
  store:"The local ledger is unavailable. Check the paper storage path and permissions.",
  integrity:"Ledger verification failed. Paper trading has stopped. Preserve the file for investigation.",
  changed:"The market or signal changed. Review a new proposal.",
  stale:"The observation expired. Wait for a fresh update and request a new review.",
  pending:"The review is no longer active. Refresh the ledger to check the outcome.",
  denied:"The local connector rejected this request. Check the account and permissions.",
  news:"A verified news feed and explicit OpenAI scan are required before a paper recommendation.",
  newsChanged:"News coverage changed, expired or is unavailable. Check Feeds and request a new scan.",
  expired:"Reconnect ChatGPT to use the OpenAI reviewer.",
  incomplete:"The model did not complete a valid news review. No order was prepared.",
  limit:"The ChatGPT usage limit was reached. Check your plan.",
  models:"Choose an available ChatGPT model.",
  unknown:"The result is uncertain. Refresh the ledger before preparing another order."
};
