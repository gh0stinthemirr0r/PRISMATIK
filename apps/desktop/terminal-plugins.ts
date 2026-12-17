import { marketBridge } from "./market-bridge.ts";
import { contextBridge } from "./context-bridge.ts";
import { newsBridge } from "./news-bridge.ts";
import { createOpenAIBridge } from "./openai-bridge.ts";
import { createNewsBook } from "./paper-news.ts";
import { researchBridge } from "./research-bridge.ts";
import { createPaperBridge } from "./paper-bridge.ts";
import { terminalSessionBridge } from "./terminal-session.ts";

export function terminalPlugins(){
  const coach=createOpenAIBridge();
  const news=createNewsBook(Date.now,coach.session);
  const paper=createPaperBridge({scan:coach.scan,session:coach.session,news});
  return [
    terminalSessionBridge(),marketBridge(paper.observe),contextBridge({observe:news.observe}),
    newsBridge({observe:news.archive}),coach.plugin,researchBridge(coach,news),paper.plugin,
  ];
}
