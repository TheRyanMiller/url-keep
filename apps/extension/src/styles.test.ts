import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, path), "utf8");

// The custom properties a stylesheet sets on a bare :root, as first written.
function rootTokens(css: string) {
  const tokens = new Map<string, string>();
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g);
  for (const [, selectors, body] of rules) {
    if (!selectors.split(",").some((selector) => selector.trim() === ":root")) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))
      if (!tokens.has(name)) tokens.set(name, value.replace(/\s+/g, " ").trim());
  }
  return tokens;
}

it("draws the panel with the web app's tokens, adding only the confirmation green", () => {
  const web = rootTokens(read("../../web/src/styles.css"));
  const panel = rootTokens(read("styles.css"));
  expect(panel.size).toBeGreaterThan(20);
  expect([...panel.keys()].filter((name) => !web.has(name))).toEqual(["--ok"]);
  for (const [name, value] of panel)
    if (web.has(name)) expect(`${name}: ${value}`).toBe(`${name}: ${web.get(name)}`);
});

it("shows every state as it ends when motion is unwelcome", () => {
  const reduced = read("styles.css").split("@media (prefers-reduced-motion: reduce)")[1];
  expect(reduced).toContain("animation-duration: 0.01ms !important");
  expect(reduced).toContain("transition-duration: 0s !important");
  expect(reduced).toMatch(/\.bar-band\s*\{\s*display: none;/);
});

it("names its typeface on the body, where Chrome would otherwise put an extension page's own", () => {
  expect(read("styles.css")).toMatch(/\nbody \{[^}]*font-family: var\(--mono\);[^}]*font-size: var\(--text-sm\);/);
});
