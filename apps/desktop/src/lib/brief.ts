import type { PaperSignal } from "./paperSignal.ts";
export function voteCode(signal:PaperSignal|undefined){
  if(!signal||signal.status!=="ready"||signal.rows.length!==3)return null;
  const bits=["trend","breakout","reversion"].map(id=>signal.rows.find(r=>r.id===id)?.state);
  if(!bits.every(v=>v==="long"||v==="flat"))return null;
  return bits.map(v=>v==="long"?"1":"0").join("");
}
export function briefingPrompt(code:string) {
  if(typeof code!=="string"||!/^[01]{3}$/.test(code))throw Error("Invalid observations");
  const votes=[...code].map(v=>v==="1"?"long":"flat");
  return "Brief a paper trading researcher on three anonymous rule targets. "+
    "Moving-average trend "+votes[0]+", range breakout "+votes[1]+", mean reversion "+votes[2]+". "+
    "These are target states. You do not know the existing position. "+
    "In up to 85 words describe agreement or disagreement, one limitation and a check for the researcher. "+
    "Use only these votes. No price claims, predictions, scores, trade instructions or personal advice. Plain text only.";
}
