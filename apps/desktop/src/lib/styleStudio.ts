export const studioKey = "prismatik-style";
export const studioGroups = [
  { id: "typeface", label: "Typeface", options: [["plex", "Plex Sans"], ["system", "System"], ["mono", "Plex Mono"]] },
  { id: "density", label: "Density", options: [["compact", "Compact"], ["standard", "Standard"], ["roomy", "Roomy"]] },
  { id: "glow", label: "Glow", options: [["off", "Off"], ["subtle", "Subtle"], ["vivid", "Vivid"]] },
  { id: "motion", label: "Motion", options: [["system", "System"], ["reduce", "Reduced"]] },
] as const;
const pigments = [
  ["Violet", "#b090ff", "#6941c7"],
  ["Sky", "#6abdff", "#0b64b8"],
  ["Lagoon", "#25dec8", "#006d70"],
  ["Lime", "#b4de60", "#526f04"],
  ["Amber", "#ffb64b", "#945106"],
  ["Rose", "#fb88ab", "#b12864"],
] as const;

export type Studio = {
  [Group in typeof studioGroups[number] as Group["id"]]: Group["options"][number][0]
} & { accent: "Theme" | typeof pigments[number][0] };
export const defaults: Studio = {
  typeface: "plex", density: "standard", glow: "subtle", motion: "system", accent: "Theme",
};

export function readStudio(raw: string | null): Studio {
  let parsed: unknown;
  try { parsed = JSON.parse(raw ?? "{}"); } catch { return { ...defaults }; }
  if (!parsed || typeof parsed !== "object") return { ...defaults };
  const data = parsed as Record<string, unknown>;
  const studio = { ...defaults };
  for (const group of studioGroups) {
    const value = group.options.find(([key]) => key === data[group.id]);
    if (value) Object.assign(studio, { [group.id]: value[0] });
  }
  studio.accent = pigments.find(([name]) => name === data.accent)?.[0] ?? "Theme";
  return studio;
}

const rgb = (hex: string) => hex.slice(1).match(/../g)!.map(pair => parseInt(pair, 16));
const mix = (a: number[], b: number[], t: number) => a.map((n, i) => Math.round(n + (b[i] - n) * t));
function luminance(channels: number[]) {
  const [r, g, b] = channels.map(n => n / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}
function contrast(a: number, b: number) {
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

/** Check each opaque surface and its selected-state tint. Keep the accent's
 * hue, moving toward white or black only as much as contrast requires. */
export function studioAccents(scheme: string, backgrounds: string[]) {
  if ((scheme !== "light" && scheme !== "dark") || backgrounds.length !== 5 ||
    backgrounds.some(hex => !/^#[a-f0-9]{6}$/i.test(hex))) return [];
  const surfaces = backgrounds.map(rgb);
  const endpoint = scheme === "light" ? [0, 0, 0] : [255, 255, 255];
  return pigments.flatMap(([name, dark, light]) => {
    const base = rgb(scheme === "light" ? light : dark);
    for (let i = 0; i <= 100; i++) {
      const candidate = mix(base, endpoint, i / 100);
      const ink = luminance(candidate);
      const ratio = Math.min(...surfaces.flatMap(bg => [
        contrast(ink, luminance(bg)), contrast(ink, luminance(mix(bg, candidate, .12))),
      ]));
      if (ratio >= 4.5) {
        return [{ name, hex: "#" + candidate.map(n => n.toString(16).padStart(2, "0")).join(""), ratio }];
      }
    }
    return [];
  });
}
