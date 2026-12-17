import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import { instruments } from "./src/lib/markets.ts";
import { readEffort, type Effort } from "./src/lib/modelChoice.ts";
import type { WebReport } from "./src/lib/webResearch.ts";
import type { NewsBook } from "./paper-news.ts";

type Research={
  session:(key:string)=>object|undefined;
  research:(key:string,index:number,symbol:string,signal:AbortSignal,effort:Effort)=>Promise<WebReport>;
};
export function researchHandler(coach:Research,news:NewsBook):Connect.NextHandleFunction{
  return async(req,res,next)=>{
    if(!req.url?.startsWith("/__research/"))return next();
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","application/json");
    res.setHeader("X-Content-Type-Options","nosniff");
    function fail(error:string,status=409){res.statusCode=status;res.end(JSON.stringify({error}));}
    const host="127.0.0.1:"+req.socket.localPort;
    const tab=req.headers["x-prismatik-tab"],effort=readEffort(req.headers["x-prismatik-effort"]);
    const match=/^\/__research\/([A-Z]{2,5})\/(0|[1-9]\d{0,2})$/.exec(req.url);
    if(!match||!instruments.some(a=>a.symbol===match[1])||!effort||req.method!=="POST"||
      req.socket.remoteAddress!=="127.0.0.1"||req.headers.host!==host||req.headers.origin!=="http://"+host||
      typeof tab!=="string"||!/^[a-f0-9]{64}$/.test(tab)||req.headers["transfer-encoding"]!==undefined||
      (req.headers["content-length"]??"0")!=="0"||req.headers["x-prismatik-share"]!=="web-research-v1")return fail("denied",403);
    const session=coach.session(tab);
    if(!session)return fail("expired");
    const abort=new AbortController();
    res.once("close",()=>abort.abort());
    try{
      const report=await coach.research(tab,+match[2],match[1],abort.signal,effort);
      if(abort.signal.aborted)return;
      if(coach.session(tab)!==session)return fail("expired");
      if(report.symbol!==match[1])return fail("incomplete");
      news.research(tab,report,session);
      res.end(JSON.stringify(report));
    }catch(e){
      fail(e instanceof Error&&["denied","expired","limit","busy","incomplete","models"].includes(e.message)?e.message:"unavailable");
    }
  };
}
export function researchBridge(coach:Research,news:NewsBook):Plugin{
  function install(server:ViteDevServer|PreviewServer){server.middlewares.use(researchHandler(coach,news));}
  return {name:"prismatik-research",configureServer:install,configurePreviewServer:install};
}
