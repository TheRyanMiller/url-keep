import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

// The palette is written twice, in the web stylesheet and in the iPhone app.
// Both must hold the same colours, and those colours must stay legible.
const css = readFileSync(resolve(import.meta.dirname, "styles.css"), "utf8");
const swift = readFileSync(resolve(import.meta.dirname, "../../ios/Shared/Appearance.swift"), "utf8");

const palettes = ["graphite", "paper", "sage", "atlantic", "plum"];
const roles = ["bg", "raised", "sunken", "fg", "muted", "faint", "accent"] as const;
type Scheme = Record<(typeof roles)[number], string>;

function web(name: string): { light: Scheme; dark: Scheme } {
  const rule = css.split(`[data-palette="${name}"] {`)[1].split("}")[0];
  const light = {} as Scheme;
  const dark = {} as Scheme;
  for (const role of roles) {
    const pair = rule.match(new RegExp(`--${role}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`));
    if (!pair) throw new Error(`${name} has no --${role}`);
    light[role] = pair[1];
    dark[role] = pair[2];
  }
  return { light, dark };
}

// The app lists each scheme in the same order as `roles`: light first, then dark.
function iphone(name: string): { light: Scheme; dark: Scheme } {
  const lists = swift.match(new RegExp(`case \\.${name}: \\(\\[([^\\]]*)\\],\\s*\\[([^\\]]*)\\]\\)`));
  if (!lists) throw new Error(`The app has no ${name} palette`);
  const scheme = (list: string) => {
    const colors = list.split(",").map((value) => `#${value.trim().replace(/^0x/, "")}`);
    expect(colors).toHaveLength(roles.length);
    return Object.fromEntries(roles.map((role, index) => [role, colors[index]])) as Scheme;
  };
  return { light: scheme(lists[1]), dark: scheme(lists[2]) };
}

function luminance(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const part = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: string, other: string) {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

it("gives the web app and the iPhone app the same five palettes", () => {
  for (const name of palettes) expect(iphone(name), name).toEqual(web(name));
});

it("keeps every strength of text legible on every surface, in both modes", () => {
  for (const name of palettes) {
    const { light, dark } = web(name);
    for (const [mode, colors] of [["light", light], ["dark", dark]] as const) {
      const where = `${name} ${mode}`;
      expect(contrast(colors.fg, colors.bg), where).toBeGreaterThanOrEqual(10);
      for (const surface of [colors.bg, colors.raised, colors.sunken]) {
        for (const text of [colors.muted, colors.faint, colors.accent]) {
          expect(contrast(text, surface), where).toBeGreaterThanOrEqual(4.5);
        }
      }
      // Metadata is stronger than a label.
      expect(contrast(colors.muted, colors.bg), where).toBeGreaterThan(contrast(colors.faint, colors.bg));
      // What sits on the accent: white in light mode, the page's colour in dark.
      expect(contrast(mode === "light" ? "#ffffff" : colors.bg, colors.accent), where).toBeGreaterThanOrEqual(4.5);
    }
  }
});
