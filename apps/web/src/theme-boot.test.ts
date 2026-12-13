// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

// The script that index.html runs before the app, so the first paint is already themed.
const boot = readFileSync(resolve("public/theme.js"), "utf8");
const root = document.documentElement;
const bars = () => [...document.querySelectorAll("meta")].map((bar) => bar.content);

beforeEach(() => {
  localStorage.clear();
  document.head.innerHTML =
    '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fafaf9" />' +
    '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#24262b" />';
});

afterEach(() => {
  delete root.dataset.theme;
  delete root.dataset.style;
  delete root.dataset.typeface;
});

it("starts in the classic style with light bars when nothing is saved", () => {
  new Function(boot)();
  expect(root.dataset).toMatchObject({ theme: "light", style: "classic", typeface: "mono" });
  expect(bars()).toEqual(["#fafaf9", "#fafaf9"]);
});

it("gives a saved style its own typeface, as the app will, and colors the bars to match", () => {
  localStorage.setItem("url_keep_theme", "dark");
  localStorage.setItem("url_keep_style", "press");
  new Function(boot)();
  expect(root.dataset).toMatchObject({ theme: "dark", style: "press", typeface: "serif" });
  expect(bars()).toEqual(["#24262b", "#24262b"]);
});

it("keeps a typeface chosen apart from the style and ignores values it does not know", () => {
  localStorage.setItem("url_keep_style", "calm");
  localStorage.setItem("url_keep_typeface", "mono");
  new Function(boot)();
  expect(root.dataset).toMatchObject({ style: "calm", typeface: "mono" });

  localStorage.setItem("url_keep_style", "other");
  localStorage.setItem("url_keep_typeface", "other");
  new Function(boot)();
  expect(root.dataset).toMatchObject({ style: "classic", typeface: "mono" });
});
