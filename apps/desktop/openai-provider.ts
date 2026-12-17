import { createHash } from "node:crypto";
import {
  paperRequest, scanRequest, type NewsLabel, type NewsScan, type PaperDecision, type PaperVotes,
} from "./src/lib/paperAI.ts";
import {lesson, type RuleId} from "./src/lib/lessons.ts";
import { reasoningOptions, supported, type Effort, type ReasoningOptions } from "./src/lib/modelChoice.ts";

const api="https://api.openai.com/v1";
const modelSlug=/^[\w.:-]{1,100}$/;
type Model={slug:string;display_name:string;reasoning?:ReasoningOptions};
export type ModelSession={accessToken:string;expiresAt:number;catalog:Model[]};
export class CoachError extends Error {
  constructor(code:"unavailable"|"expired"|"limit"|"incomplete"|"busy"|"denied"|"models"){super(code);}
}

function requireOnline(){
  if(process.env.PRISMATIK_OFFLINE!==undefined && process.env.PRISMATIK_OFFLINE!=="0") {
    throw new CoachError("unavailable");
  }
}

// JSON parser errors may quote response text. Never include that text in errors.
function parseObject(text:string,code:"incomplete"|"models"){
  try {
    const value=JSON.parse(text);
    if(value && typeof value==="object" && !Array.isArray(value))return value;
  }catch { /* Report a bounded local code below. */ }
  throw new CoachError(code);
}

async function readLimited(response:Response,max:number) {
  if(!response.ok) {
    await response.body?.cancel().catch(()=>{});
    if(response.status===401)throw new CoachError("expired");
    if(response.status===403)throw new CoachError("denied");
    if(response.status===429)throw new CoachError("limit");
    throw new CoachError("unavailable");
  }
  if(!response.body)throw new CoachError("incomplete");
  const reader=response.body.getReader();
  let size=0, text="";
  const decoder=new TextDecoder("utf-8",{fatal:true});
  try{
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>max)throw new CoachError("incomplete");
      text+=decoder.decode(value,{stream:true});
    }
    return text+decoder.decode();
  } catch(error) {
    if(error instanceof Error && error.name==="AbortError")throw error;
    throw new CoachError("incomplete");
  } finally {await reader.cancel().catch(()=>{});}
}

// A paper selection requires one assistant message and a complete final response
// that agrees with the streamed text. Never treat a tool, refusal or second message
// as commentary around an otherwise valid code.
function paperStream() {
  let id: string | undefined;
  let index: number | undefined;
  let textDone = false;
  let started = false;
  function message(item: any, text: string, complete: boolean) {
    if (item?.type !== "message" || item.role !== "assistant" ||
        (complete && (item.status !== "completed" || !Array.isArray(item.content) ||
          item.content.length !== 1 || item.content[0]?.type !== "output_text" ||
          item.content[0].text !== text))) throw new CoachError("incomplete");
    if (item.id !== undefined) bind(item.id, undefined);
  }
  function bind(itemId: unknown, outputIndex: unknown) {
    if (itemId !== undefined) {
      if (typeof itemId !== "string" || !itemId || (id !== undefined && itemId !== id))
        throw new CoachError("incomplete");
      id = itemId;
    }
    if (outputIndex !== undefined) {
      if (typeof outputIndex !== "number" || !Number.isSafeInteger(outputIndex) || outputIndex < 0 ||
          (index !== undefined && index !== outputIndex)) throw new CoachError("incomplete");
      index = outputIndex;
    }
  }
  return (event: any, text: string) => {
    const type = event.type;
    if (["response.created", "response.queued", "response.in_progress"].includes(type)) return;
    if (type === "response.completed") {
      const output = event.response?.output;
      if (!Array.isArray(output)) throw new CoachError("incomplete");
      const messages = output.filter(item => item?.type !== "reasoning");
      if (messages.length !== 1) throw new CoachError("incomplete");
      message(messages[0], text, true);
      bind(messages[0].id, output.indexOf(messages[0]));
      return;
    }
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      if (event.item?.type === "reasoning") return;
      if (type === "response.output_item.added") {
        if (started) throw new CoachError("incomplete");
        started = true;
      }
      message(event.item, text, type === "response.output_item.done");
      bind(event.item.id, event.output_index);
      return;
    }
    if (event.content_index !== undefined && event.content_index !== 0) throw new CoachError("incomplete");
    bind(event.item_id, event.output_index);
    if (type === "response.content_part.added" || type === "response.content_part.done") {
      if (event.part?.type !== "output_text" || (type === "response.content_part.done" && event.part.text !== text))
        throw new CoachError("incomplete");
      return;
    }
    if (type === "response.output_text.delta" && !textDone) return;
    if (type === "response.output_text.done" && !textDone && event.text === text) {
      textDone = true;
      return;
    }
    throw new CoachError("incomplete");
  };
}

// Never display provisional output. A 200 response can still fail in-stream.
function finishedResponse(events:string, paper:boolean){
  const validate = paper ? paperStream() : undefined;
  let text="",complete=false,ended=false;
  for(const frame of events.replace(/\r\n?/g,"\n").split("\n\n")){
    const payload=frame.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trimStart()).join("\n");
    if(!payload)continue;
    if(ended)throw new CoachError("incomplete");
    if(payload==="[DONE]"){
      if(!complete)throw new CoachError("incomplete");
      ended=true;
      continue;
    }
    const event=parseObject(payload,"incomplete");
    if(typeof event.type!=="string")throw new CoachError("incomplete");
    if(["error","response.failed","response.incomplete","response.cancelled",
        "response.refusal.delta","response.refusal.done"].includes(event.type)){
      const code=event.response?.error?.code??event.error?.code??event.code;
      throw new CoachError(code==="subscription_sharing_usage_limit_exceeded"?"limit":"incomplete");
    }
    if(complete)throw new CoachError("incomplete");
    validate?.(event,text);
    if(event.type==="response.output_text.delta"){
      if(typeof event.delta!=="string")throw new CoachError("incomplete");
      text+=event.delta;
      if(text.length>8192)throw new CoachError("incomplete");
    }
    if(event.type==="response.completed"){
      if(event.response!==undefined && (event.response?.status!=="completed" || event.response.error ||
          event.response.incomplete_details))throw new CoachError("incomplete");
      complete=true;
    }
  }
  if(!complete||!text.trim())throw new CoachError("incomplete");
  return paper ? text : text.trim();
}

export function finishedLesson(events:string){
  return finishedResponse(events,false);
}

export async function listModels(accessToken:string,signal:AbortSignal){
  requireOnline();
  const response=await fetch(api+"/models",{headers:{Authorization:"Bearer "+accessToken},redirect:"error",
    credentials:"omit",cache:"no-store",
    signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
  const value=parseObject(await readLimited(response,4*1024*1024),"models");
  if(!Array.isArray(value?.models))throw new CoachError("models");
  const catalog:Model[]=[];
  const seen=new Set<string>();
  for(const m of value.models){
    if(m?.visibility==="list" && typeof m.slug==="string" && modelSlug.test(m.slug) && !seen.has(m.slug) &&
       typeof m.display_name==="string" && m.display_name.trim().length && m.display_name.length<=100 &&
       !/[\p{Cc}\p{Bidi_Control}]/u.test(m.display_name)){
      seen.add(m.slug);
      const reasoning = reasoningOptions(m);
      catalog.push({slug:m.slug,display_name:m.display_name.trim(),...(reasoning ? {reasoning} : {})});
      if(catalog.length===1000)break; // Local lesson routes accept three-digit indices.
    }
  }
  if(!catalog.length)throw new CoachError("models");
  return catalog;
}

async function requestModel(session:ModelSession,index:number,prompt:string,signal:AbortSignal,
                            effort:Effort="default",web=false){
  requireOnline();
  if(!Number.isSafeInteger(session.expiresAt) || session.expiresAt<=Date.now())throw new CoachError("expired");
  if(!Number.isSafeInteger(index) || index<0 || index>=session.catalog.length)throw new CoachError("models");
  const entry=session.catalog[index];
  if(!entry || typeof entry.slug!=="string" || !modelSlug.test(entry.slug) ||
      !supported(entry.reasoning,effort))throw new CoachError("models");
  signal.throwIfAborted();
  const model=entry.slug;
  const body=JSON.stringify({
    model,store:false,stream:true,input:[{role:"user",content:prompt}],
    ...(effort==="default"?{}:{reasoning:{effort}}),
    ...(web?{tools:[{type:"web_search",external_web_access:true}],tool_choice:"required"}:{}),
  });
  const response=await fetch(api+"/responses",{
    method:"POST",headers:{Authorization:"Bearer "+session.accessToken,"Content-Type":"application/json"},
    body,redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.any([signal,AbortSignal.timeout(60000)]),
  });
  const events=await readLimited(response,1024*1024);
  if(response.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="text/event-stream")throw new CoachError("incomplete");
  if(session.expiresAt<=Date.now())throw new CoachError("expired");
  signal.throwIfAborted();
  requireOnline();
  return {events,model};
}

// The research module owns the fixed question and citation validation.
// No lesson, brief or paper scan can enable a tool through a request header.
export async function webEvents(session: ModelSession, index: number, prompt: string, signal: AbortSignal,
                                effort: Effort = "default"): Promise<{ events: string; model: string }> {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 8192) throw new CoachError("denied");
  return requestModel(session, index, prompt, signal, effort, true);
}

import { briefingPrompt } from "./src/lib/brief.ts";
export async function summarizeVotes(session:ModelSession,index:number,code:string,signal:AbortSignal,effort:Effort="default"){
  const {events}=await requestModel(session,index,briefingPrompt(code),signal,effort);
  return finishedLesson(events);
}

export async function explain(session:ModelSession,index:number,rule:RuleId,topic:number,signal:AbortSignal,effort:Effort="default"){
  const {events}=await requestModel(session,index,lesson(rule,topic),signal,effort);
  return finishedLesson(events);
}

const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type CodeRequest<T> = { prompt: string; parse: (text: string) => T | null };
async function requestCodes<T extends object>(session: ModelSession, index: number,
    build: () => CodeRequest<T>, signal: AbortSignal, effort: Effort) {
  let request: CodeRequest<T>;
  try { request = build(); }
  catch { throw new CoachError("denied"); }
  try {
    const {events, model} = await requestModel(session, index, request.prompt, signal, effort);
    const text = finishedResponse(events, true);
    const selection = request.parse(text);
    if (!selection) throw new CoachError("incomplete");
    return { selection, evidence: { model, promptHash: digest(request.prompt), responseHash: digest(text) } };
  } catch (error) {
    // Transport, cancellation and parser details never leave this boundary.
    throw error instanceof CoachError ? error : new CoachError("unavailable");
  }
}

export async function recommendPaper(session: ModelSession, index: number, votes: PaperVotes,
                                     signal: AbortSignal, effort: Effort = "default"): Promise<PaperDecision> {
  const { selection, evidence } = await requestCodes(session, index, () => paperRequest(votes), signal, effort);
  return { ...selection, ...evidence };
}

export async function scanNews(session: ModelSession, index: number, labels: NewsLabel[],
                               votes: PaperVotes | undefined, signal: AbortSignal, effort: Effort = "default"): Promise<NewsScan> {
  const { selection, evidence } = await requestCodes(session, index, () => scanRequest(labels, votes), signal, effort);
  const { verdict, rationale, decision } = selection;
  return decision
    ? { verdict, rationale, ...evidence, decision: { ...decision, ...evidence } }
    : { verdict, rationale, ...evidence };
}
