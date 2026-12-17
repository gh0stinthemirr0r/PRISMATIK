import {writable} from "svelte/store";
import {instruments, type Asset, type Market} from "./markets";
import {marketLink} from "./destinations";

export type Selection = {market:Market;crypto:Asset;stocks:Asset;interval:number};
export const selected = writable<Selection>({
  market:"crypto",crypto:instruments[0],stocks:instruments.find(i=>i.market==="stocks")!,interval:5
});
export function deskLink(s:Selection, market=s.market, surface=false){
  return marketLink(s[market])+"&interval="+s.interval+(surface?"&view=surface":"");
}
export function researchLink(route:string, s:Selection){
  const asset=route==="filings"?s.stocks:s[s.market];
  return "/workspace/"+route+"?market="+asset.market+"&asset="+asset.symbol;
}
