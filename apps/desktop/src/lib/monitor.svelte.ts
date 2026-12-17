import { terminalFetch } from "./terminalFetch.ts";
import { untrack } from "svelte";
import { tabNonce } from "./localTab";
import { issues, requestSnapshot } from "./feed";
import { observeMarket, sessionBars } from "./references";
import { instruments, type Market } from "./markets";
import { defaultLimits } from "./scanner";
import { runSweep } from "./scanFeed";
import { scanRows } from "./scanBoard";
import type { Frame } from "./intelligence";
import { inspectWatch, WatchMemory, policy, type Finding, type Policy } from "./agentWatch";
import { paperErrors, type PaperAccount } from "./paper";
import { validRiskAccount } from "./paperRisk";

export class DeskMonitor {
  samples=$state.raw<Frame["samples"]>({});
  history=$state.raw<Frame[]>([]);
  loading=$state.raw<Partial<Record<Market,string>>>({});
  account=$state.raw<PaperAccount|null>(null);
  failure=$state("");
  sequence=0;
  alerts=$state(false);
  message=$state("");
  following=$state(false);
  paused=$state(false);
  revision=$state(0);
  memory=new WatchMemory();
  sourceKey="";
  rules=$state.raw<Policy>(policy());
  findings=$state.raw<Finding[]>([]);
  reviewed=$state(0);
  checkedAt=$state(0);
  configure(rules:Policy){
    this.rules=rules;
    this.memory=new WatchMemory();
    this.checkedAt=0;
    this.reviewed=0;
  }

  async toggleAlerts(){
    if(this.alerts){this.alerts=false;this.message="";return;}
    try{
      if(typeof Notification==="undefined"||await Notification.requestPermission()!=="granted")throw Error();
      this.alerts=true;
      this.message="Desktop alerts enabled for active agents while monitoring.";
    }catch{this.message="Notifications unavailable. Check your browser permissions.";}
  }
  private inspect(period:number,now:number){
    if(!this.account)return;
    const rows=scanRows(instruments,this.samples,period,now,this.account,"consensus",defaultLimits,{});
    const {findings,coverage}=inspectWatch(rows,this.account,this.rules,this.memory,now);
    this.reviewed=coverage.length;
    this.checkedAt=now;
    if(!findings.length)return;
    this.findings=[...findings,...this.findings].slice(0,80);
    if(!this.alerts)return;
    try{
      const popup=new Notification("PRISMATIK · Market watch",{tag:"prismatik-watch",
        body:findings.map(row=>[row.symbol,row.title].filter(Boolean).join(" · ")).join(" / ")});
      popup.onclick=()=>{window.focus();popup.close();};
    }catch{this.alerts=false;this.message="The browser could not show desktop alerts.";}
  }
  accept(account:PaperAccount){
    this.sequence++;
    this.account=account;
    this.failure="";
  }
  connect(active:boolean,period:number,enabled:Record<Market,boolean>,tick:(time:number)=>void){
    void this.revision;
    return untrack(()=>{
      sessionBars.clear();
      this.samples={};this.loading={};this.history=[];this.failure="";this.account=null;
      this.checkedAt=0;this.reviewed=0;
      const scope=[period,enabled.crypto,enabled.stocks].join("/");
      if(scope!==this.sourceKey){
        this.sourceKey=scope;
        this.memory=new WatchMemory();
        this.findings=[];
      }
      if(!active)return;
      const controller=new AbortController();
      const {signal}=controller;
      const refresh=async()=>{
        const id=++this.sequence;
        try{
          const res=await terminalFetch("/__paper/status",{method:"POST",cache:"no-store",credentials:"omit",
            headers:{"X-Prismatik-Tab":tabNonce()},signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
          const body=await res.json();
          if(!res.ok||body?.error||!validRiskAccount(body))throw Error(body?.error??"unavailable");
          if(!signal.aborted&&this.sequence===id){this.accept(body);this.inspect(period,Date.now());}
        }catch(e){
          if(signal.aborted||this.sequence!==id)return;
          this.account=null;
          this.failure=e instanceof Error&&Object.hasOwn(paperErrors,e.message)?paperErrors[e.message]:paperErrors.unavailable;
        }
      };
      void refresh();
      const timer=setInterval(refresh,15000);
      const stops=(["crypto","stocks"] as Market[]).filter(m=>enabled[m]).map(m=>runSweep(m,
        (asset,signal)=>requestSnapshot(asset,period,signal,true),
        (asset,result)=>{
          const at=Date.now();
          tick(at);
          this.samples={...this.samples,[asset.symbol]:result};
          if(typeof result!=="string"){
            observeMarket(result,at);
            this.history=[...this.history.slice(-89),{at,account:this.account,samples:this.samples}];
            this.inspect(period,at);
          }
        },asset=>{this.loading={...this.loading,[m]:asset?.symbol};}
      ));
      return ()=>{controller.abort();clearInterval(timer);stops.forEach(stop=>stop());};
    });
  }
  problem(market:Market){
    for(const i of instruments)if(i.market===market){
      const sample=this.samples[i.symbol];
      if(typeof sample==="string")return issues[sample];
    }
    return "";
  }
}
