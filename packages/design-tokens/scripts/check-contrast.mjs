#!/usr/bin/env node

import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const foregrounds = ["text-primary", "text-secondary", "text-tertiary", "up", "down", "stale", "brand-primary", "chart-secondary", "chart-accent"];
const surfaces = ["surface-0", "surface-1", "surface-2", "surface-solid"];
const lights = ["ray", "split", "scatter", "core"];

// The checked colors are opaque hex tokens. Refuse unknown formats rather than
// comparing a default value if a declaration goes missing or becomes translucent.
function themeTokens(theme) {
  const block = [...css.matchAll(/\[data-theme=["']([\w-]+)["']\]\s*\{([^}]*)\}/g)]
    .find((match) => match[1] === theme)?.[2];
  if (!block) throw new Error("Missing theme " + theme);
  if (!/--theme-scheme:\s*(dark|light);/.test(block)) throw new Error("Missing color scheme for " + theme);
  if (!/--light-bend:\s*-?\d+deg;/.test(block)) throw new Error("Missing refraction angle for " + theme);
  const tokens = new Map([...block.matchAll(/--color-([\w-]+)\s*:\s*([^;]+);/g)]
    .map(([, name, value]) => [name, value.trim()]));
  for (const [, name, hex] of block.matchAll(/--light-(\w+):\s*(#[\da-f]{6});/gi)) tokens.set(name, hex.toLowerCase());
  for (const name of [...foregrounds, ...surfaces, "surface-3", "border-default", "border-strong"]) {
    if (!/^#[0-9a-f]{6}$/i.test(tokens.get(name) ?? "")) {
      throw new Error("Missing or invalid " + theme + " --color-" + name);
    }
  }
  for (const name of lights) {
    if (!tokens.has(name)) throw new Error("Missing or invalid " + theme + " --light-" + name);
  }
  return tokens;
}

function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map((value) => parseInt(value, 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground, background) {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

// The active label and icon sit over an opaque 14% split gradient with a
// separate ray on the edge. Check the full mix of both as an upper bound.
function mix(from, to, amount) {
  const rgb = (hex) => hex.slice(1).match(/../g).map(channel => parseInt(channel, 16));
  const destination = rgb(to);
  return "#" + rgb(from).map((channel, i) =>
    Math.round(channel + amount * (destination[i] - channel)).toString(16).padStart(2, "0")
  ).join("");
}

let failed = false;
const themes = [...css.matchAll(/\[data-theme="([\w-]+)"\]/g)].map(m => m[1]);
if (!themes.includes("dark") || !themes.includes("light")) throw new Error("Missing base themes");
if (themes.length !== 50 || new Set(themes).size !== themes.length) throw new Error("Expected 50 distinct theme IDs");
const palettes = new Set();
const spectra = new Set();
let lightChecks = 0;
for (const theme of themes) {
  const tokens = themeTokens(theme);
  const signature = [...surfaces, ...foregrounds].map(key => tokens.get(key)).join();
  if (palettes.has(signature)) throw new Error("Duplicate palette " + theme);
  palettes.add(signature);
  const spectrum = lights.map(key => tokens.get(key));
  if (new Set(spectrum).size !== lights.length || spectra.has(spectrum.join())) throw new Error("Duplicate light colors in " + theme);
  spectra.add(spectrum.join());
  const solid = tokens.get("surface-solid");
  const selected = mix(mix(solid, tokens.get("split"), .14), tokens.get("ray"), .17);
  for (const name of [...lights, "text-primary"]) {
    const ratio = contrast(tokens.get(name), name === "text-primary" ? selected : solid);
    lightChecks++;
    if (ratio < (name === "text-primary" || name === "core" ? 4.5 : 3)) {
      console.error(`FAIL ${theme} ${name} on ${name === "text-primary" ? "selected nav" : "solid"} · ${ratio.toFixed(2)}:1`);
      failed = true;
    }
  }
  // Interpolate both segments of the active rail icon, including the
  // potentially lower-luminance hues between the endpoints.
  const core = tokens.get("core");
  const stops = [core, mix(tokens.get("ray"), core, .2), mix(tokens.get("scatter"), core, .38)];
  for (let i = 0; i <= 20; i++) {
    const stroke = i < 10 ? mix(stops[0], stops[1], i / 10) : mix(stops[1], stops[2], (i - 10) / 10);
    const ratio = contrast(stroke, selected);
    lightChecks++;
    if (ratio < 3) {
      console.error(`FAIL ${theme} icon sample ${i} on selected nav · ${ratio.toFixed(2)}:1`);
      failed = true;
    }
  }
  let minimum = Infinity;
  let chart = Infinity;
  for (const surface of surfaces) {
    for (const name of foregrounds) {
      const ratio = contrast(tokens.get(name), tokens.get(surface));
      // The scene's accent is a graphic. The secondary color also labels data.
      if (name === "chart-accent") chart = Math.min(chart, ratio);
      else minimum = Math.min(minimum, ratio);
      if (ratio < (name === "chart-accent" ? 3 : 4.5)) {
        console.error(`FAIL ${theme} ${name} on ${surface} · ${ratio.toFixed(2)}:1`);
        failed = true;
      }
    }
  }
  if (minimum >= 4.5 && chart >= 3) console.log(`PASS ${theme} · minimum text ${minimum.toFixed(2)}:1 · chart accent ${chart.toFixed(2)}:1`);
}

if (failed) process.exitCode = 1;
else console.log(`${themes.length} palettes · ${themes.length * surfaces.length * foregrounds.length} contrast checks and ${lightChecks} light and navigation checks passed.`);
