// Stage the host runtime and exactly the four desktop connectors. No local
// policy, .env file, login or data directory is part of the package.
import { copyFile, mkdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "../..");
const outDir = resolve(root, "src-tauri/target/terminal");
const suffix = process.platform === "win32" ? ".exe" : "";
const programs = ["market_desk", "context_desk", "paper_desk", "alpaca_desk"];
const release = process.argv.includes("--release");
if (release || process.argv.includes("--debug")) {
  execFileSync("cargo", [
    "build", "--locked", "-p", "prismatik-application", ...(release ? ["--release"] : []),
    ...programs.flatMap(name => ["--bin", name]),
  ], { cwd: repo, stdio:"inherit" });
}
await mkdir(outDir, { recursive: true });
await build({
  root, configFile:false, publicDir:false, envFile:false,
  build:{
    ssr:resolve(root, "native-terminal.ts"), target:"node22", outDir, emptyOutDir:true,
    rollupOptions:{ output:{ format:"es", entryFileNames:"terminal.mjs", inlineDynamicImports:true } },
  },
});
const target = resolve(repo, process.env.CARGO_TARGET_DIR ?? "target", release ? "release" : "debug");
for (const name of programs) {
  const source = resolve(target, name + suffix);
  await copyFile(source, resolve(outDir, basename(source)));
}
await copyFile(process.execPath, resolve(outDir, "node" + suffix));

