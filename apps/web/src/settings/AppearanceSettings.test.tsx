// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceSettings } from "./AppearanceSettings";

const root = document.documentElement;
const option = (name: string) => screen.getByRole("button", { name });
const compact = () => screen.getByRole("switch", { name: "compact list" });

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete root.dataset.theme;
  delete root.dataset.palette;
  delete root.dataset.style;
  delete root.dataset.typeface;
});

it("selects the style’s font and remembers a later font choice independently", () => {
  const settings = render(<AppearanceSettings />);
  const picker = within(screen.getByRole("group", { name: "typeface" }));
  expect(picker.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "mono",
    "serif",
    "sans",
  ]);
  expect(option("classic")).toHaveAttribute("aria-pressed", "true");
  expect(option("mono")).toHaveAttribute("aria-pressed", "true");
  expect(root.dataset.typeface).toBe("mono");
  expect(compact()).not.toBeChecked();

  fireEvent.click(option("dark"));
  fireEvent.click(compact());
  fireEvent.click(option("press"));
  expect(option("serif")).toHaveAttribute("aria-pressed", "true");
  expect(root.dataset).toMatchObject({ style: "press", typeface: "serif", theme: "dark" });

  fireEvent.click(option("mono"));
  expect(root.dataset).toMatchObject({ style: "press", typeface: "mono" });
  settings.unmount();
  render(<AppearanceSettings />);
  expect(root.dataset).toMatchObject({ style: "press", typeface: "mono", theme: "dark" });
  expect(option("mono")).toHaveAttribute("aria-pressed", "true");
  expect(compact()).toBeChecked();

  fireEvent.click(option("calm"));
  expect(option("sans")).toHaveAttribute("aria-pressed", "true");
  expect(root.dataset).toMatchObject({ style: "calm", typeface: "sans", theme: "dark" });
  expect(localStorage.getItem("url_keep_typeface")).toBe("sans");
  fireEvent.click(option("mono"));
  fireEvent.click(option("calm"));
  expect(option("sans")).toHaveAttribute("aria-pressed", "true");
  expect(compact()).toBeChecked();
});

it("starts every style on graphite and remembers a palette chosen apart from the style", () => {
  localStorage.setItem("url_keep_style", "press");
  const settings = render(<AppearanceSettings />);
  expect(option("graphite")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(option("calm"));
  expect(option("graphite")).toHaveAttribute("aria-pressed", "true");
  expect(localStorage.getItem("url_keep_palette")).toBeNull();
  fireEvent.click(option("atlantic"));
  fireEvent.click(option("dark"));
  settings.unmount();
  render(<AppearanceSettings />);
  expect(root.dataset).toMatchObject({
    palette: "atlantic",
    theme: "dark",
    typeface: "sans",
    style: "calm",
  });
  fireEvent.click(option("press"));
  fireEvent.click(option("light"));
  expect(option("atlantic")).toHaveAttribute("aria-pressed", "true");
});

it("responds to other tabs and falls back safely for unknown values", () => {
  localStorage.setItem("url_keep_style", "other");
  localStorage.setItem("url_keep_typeface", "other");
  localStorage.setItem("url_keep_palette", "unknown");
  render(<AppearanceSettings />);
  expect(root.dataset).toMatchObject({ style: "classic", typeface: "mono", palette: "graphite" });

  localStorage.setItem("url_keep_style", "press");
  localStorage.setItem("url_keep_compact", "true");
  fireEvent(window, new StorageEvent("storage", { key: "url_keep_style" }));
  expect(option("press")).toHaveAttribute("aria-pressed", "true");
  expect(option("serif")).toHaveAttribute("aria-pressed", "true");
  expect(root.dataset.typeface).toBe("serif");
  expect(compact()).toBeChecked();
  localStorage.setItem("url_keep_palette", "plum");
  fireEvent(window, new StorageEvent("storage", { key: "url_keep_palette" }));
  expect(option("plum")).toHaveAttribute("aria-pressed", "true");

  localStorage.clear();
  fireEvent(window, new StorageEvent("storage"));
  expect(option("classic")).toHaveAttribute("aria-pressed", "true");
  expect(option("graphite")).toHaveAttribute("aria-pressed", "true");
  expect(compact()).not.toBeChecked();
});

it("allows changes for this session when device storage is unavailable", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  render(<AppearanceSettings />);
  fireEvent.click(option("sage"));
  fireEvent.click(option("press"));
  fireEvent.click(compact());
  fireEvent.click(option("dark"));
  expect(root.dataset).toMatchObject({
    style: "press",
    typeface: "serif",
    theme: "dark",
    palette: "sage",
  });
  expect(compact()).toBeChecked();
});
