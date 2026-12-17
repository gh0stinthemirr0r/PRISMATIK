import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { defaults, readStudio, studioAccents, studioGroups } from "../src/lib/styleStudio.ts";

const css = readFileSync(new URL("../../../packages/design-tokens/tokens.css", import.meta.url), "utf8");
const colors = (hex: string) => hex.slice(1).match(/../g)!.map(v => parseInt(v, 16));
function luminance(values: number[]) {
  return values.reduce((sum, v, i) => {
    const s = v / 255;
    return sum + [.2126, .7152, .0722][i] * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4);
  }, 0);
}

describe("Style studio", () => {
  it("accepts the enumerated local preferences only", () => {
    for (const text of [null, "false", "null", "[1,2,3]", "bad json", '{"accent":"#ffffff","motion":true,"typeface":"url(x)"}']) {
      assert.deepEqual(readStudio(text), defaults);
    }
    for (const g of studioGroups) {
      for (const [id] of g.options) assert.equal(readStudio(JSON.stringify({ [g.id]: id }))[g.id], id);
    }
    const saved = { typeface: "mono", density: "compact", glow: "vivid", motion: "reduce", accent: "Amber" };
    assert.deepEqual(readStudio(JSON.stringify({ ...saved, unknown: true })), saved);
    assert.equal(readStudio('{"glow":"bright","motion":"reduce"}').motion, "reduce");
  });

  it("provides six legible ink colors on every base surface and selected tint", () => {
    const themes = [...css.matchAll(/\[data-theme="([\w-]+)"\]\s*\{([^}]*)\}/g)];
    assert.equal(themes.length, 50);
    for (const [, name, body] of themes) {
      const backgrounds = [...body.matchAll(/--color-surface-[\w-]+:\s*(#[a-f\d]+);/gi)].map(m => m[1]);
      const scheme = body.match(/--theme-scheme:\s*(light|dark);/)![1];
      const accents = studioAccents(scheme, backgrounds);
      assert.equal(accents.length, 6, name);
      assert.equal(new Set(accents.map(a => a.hex)).size, 6);
      for (const accent of accents) {
        assert.equal(readStudio(JSON.stringify({ accent: accent.name })).accent, accent.name);
        assert.match(accent.hex, /^#[\da-f]{6}$/);
        const ink = colors(accent.hex);
        const fg = luminance(ink);
        for (const background of backgrounds) for (const alpha of [0, .12]) {
          const bg = luminance(colors(background).map((v, i) => Math.round(v * (1 - alpha) + ink[i] * alpha)));
          assert.ok((Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05) >= 4.5, name + " / " + accent.name);
        }
      }
    }
  });

  it("falls back to a theme's native ink when checked tokens are unavailable", () => {
    assert.deepEqual(studioAccents("light", []), []);
    assert.deepEqual(studioAccents("blue", Array(5).fill("#000000")), []);
    assert.deepEqual(studioAccents("dark", Array(5).fill("var(--custom)")), []);
  });
});

