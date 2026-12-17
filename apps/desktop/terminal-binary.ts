import type {ChildProcessWithoutNullStreams} from "node:child_process";
import {basename,dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

const source=fileURLToPath(import.meta.url);
// The Tauri resource directory contains only the prepared, fixed binaries.
const bin=basename(source)==="terminal.mjs"?dirname(source):resolve(dirname(source),"../../target/debug");
export const terminalBinary=(name:"market_desk"|"context_desk"|"paper_desk"|"alpaca_desk")=>
  resolve(bin,name+(process.platform==="win32"?".exe":""));

// The readers consume newline-delimited jobs until EOF. Give an idle reader
// time to drop its HTTP client and flush local observations on shutdown.
export function retireReader(child: ChildProcessWithoutNullStreams) {
  const fallback = setTimeout(() => child.kill(), 1000).unref();
  child.once("close", () => clearTimeout(fallback));
  child.stdin.end();
}
