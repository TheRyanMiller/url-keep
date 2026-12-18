// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

// The script that index.html runs before the app, so the first paint is already themed.
const boot = readFileSync(resolve(import.meta.dirname, "../public/theme.js"), "utf8");
const root = document.documentElement;
const bars = () => [...document.querySelectorAll("meta")].map((bar) => bar.content);

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML =
    '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fcfcfb" />' +
    '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0e0f11" />';
});

afterEach(() => {
  delete root.dataset.theme;
  delete root.dataset.palette;
  delete root.dataset.style;
  delete root.dataset.typeface;
});

it("starts in the classic style with light bars when nothing is saved", () => {
  new Function(boot)();
  expect(root.dataset).toMatchObject({
    theme: "light",
    style: "classic",
    typeface: "mono",
    palette: "graphite",
  });
  expect(bars()).toEqual(["#fcfcfb", "#fcfcfb"]);
});

it("gives a saved style its own typeface, as the app will, and leaves the palette alone", () => {
  localStorage.setItem("url_keep_theme", "dark");
  localStorage.setItem("url_keep_style", "press");
  new Function(boot)();
  expect(root.dataset).toMatchObject({
    theme: "dark",
    style: "press",
    typeface: "serif",
    palette: "graphite",
  });
  expect(bars()).toEqual(["#0e0f11", "#0e0f11"]);
});

it("paints both browser bars with the selected palette in either mode before React starts", () => {
  const css = readFileSync(resolve(import.meta.dirname, "styles.css"), "utf8");
  for (const name of ["graphite", "paper", "sage", "atlantic", "plum"]) {
    const rule = css.split(`[data-palette="${name}"] {`)[1].split("}")[0];
    const colors = rule.match(/--bg: light-dark\((#\w+), (#\w+)\)/)!;
    for (const mode of ["light", "dark"]) {
      localStorage.setItem("url_keep_style", "press");
      localStorage.setItem("url_keep_palette", name);
      localStorage.setItem("url_keep_theme", mode);
      new Function(boot)();
      expect(root.dataset).toMatchObject({ palette: name, style: "press", theme: mode });
      const page = colors[mode === "light" ? 1 : 2];
      expect(bars()).toEqual([page, page]);
    }
  }
});

it("keeps a typeface chosen apart from the style and ignores values it does not know", () => {
  localStorage.setItem("url_keep_style", "calm");
  localStorage.setItem("url_keep_palette", "constructor");
  localStorage.setItem("url_keep_typeface", "mono");
  new Function(boot)();
  expect(root.dataset).toMatchObject({ style: "calm", typeface: "mono", palette: "graphite" });

  localStorage.setItem("url_keep_style", "other");
  localStorage.setItem("url_keep_typeface", "other");
  new Function(boot)();
  expect(root.dataset).toMatchObject({ style: "classic", typeface: "mono" });
});
