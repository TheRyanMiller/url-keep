// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  delete root.dataset.style;
  delete root.dataset.typeface;
});

it("applies a matching face with each style and keeps color and list density independent", () => {
  const settings = render(<AppearanceSettings />);
  expect(option("classic")).toHaveAttribute("aria-pressed", "true");
  expect(option("mono")).toHaveAttribute("aria-pressed", "true");
  expect(compact()).not.toBeChecked();

  fireEvent.click(option("dark"));
  fireEvent.click(compact());
  fireEvent.click(option("press"));
  expect(root.dataset).toMatchObject({ style: "press", typeface: "serif", theme: "dark" });
  fireEvent.click(option("calm"));
  expect(root.dataset).toMatchObject({ style: "calm", typeface: "sans", theme: "dark" });
  fireEvent.click(option("mono"));
  settings.unmount();

  render(<AppearanceSettings />);
  expect(root.dataset).toMatchObject({ style: "calm", typeface: "mono", theme: "dark" });
  expect(compact()).toBeChecked();
  fireEvent.click(compact());
  expect(compact()).not.toBeChecked();
  expect(option("calm")).toHaveAttribute("aria-pressed", "true");
});

it("responds to other tabs and falls back safely for unknown values", () => {
  localStorage.setItem("url_keep_style", "other");
  localStorage.setItem("url_keep_typeface", "other");
  render(<AppearanceSettings />);
  expect(root.dataset).toMatchObject({ style: "classic", typeface: "mono" });

  localStorage.setItem("url_keep_style", "press");
  localStorage.setItem("url_keep_compact", "true");
  fireEvent(window, new StorageEvent("storage", { key: "url_keep_style" }));
  expect(option("press")).toHaveAttribute("aria-pressed", "true");
  expect(option("serif")).toHaveAttribute("aria-pressed", "true");
  expect(compact()).toBeChecked();

  localStorage.clear();
  fireEvent(window, new StorageEvent("storage"));
  expect(option("classic")).toHaveAttribute("aria-pressed", "true");
  expect(compact()).not.toBeChecked();
});

it("allows changes for this session when device storage is unavailable", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
  render(<AppearanceSettings />);
  fireEvent.click(option("press"));
  fireEvent.click(compact());
  fireEvent.click(option("dark"));
  expect(root.dataset).toMatchObject({ style: "press", typeface: "serif", theme: "dark" });
  expect(compact()).toBeChecked();
});
