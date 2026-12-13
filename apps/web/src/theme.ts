import { useSyncExternalStore } from "react";

export type ThemePreference = "system" | "light" | "dark";
const STORAGE_KEY = "url_keep_theme";
const system = window.matchMedia?.("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
let unsaved: ThemePreference | undefined;

function preference(): ThemePreference {
  if (unsaved) return unsaved;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage can be disabled.
  }
  return "system";
}

function resolved(choice: ThemePreference) {
  return choice === "system" ? (system?.matches ? "dark" : "light") : choice;
}

function apply() {
  const theme = resolved(preference());
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "dark" ? "#111111" : "#ffffff");
  listeners.forEach((listener) => listener());
}

function setPreference(choice: ThemePreference) {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
    unsaved = undefined;
  } catch {
    unsaved = choice;
  }
  apply();
}

function storageChanged(event: StorageEvent) {
  if (event.key === STORAGE_KEY || event.key === null) apply();
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    system?.addEventListener("change", apply);
    window.addEventListener("storage", storageChanged);
    apply();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    system?.removeEventListener("change", apply);
    window.removeEventListener("storage", storageChanged);
  };
}

export function useTheme() {
  const choice = useSyncExternalStore(subscribe, preference);
  const theme = useSyncExternalStore(subscribe, () => resolved(preference()));
  return { preference: choice, theme, setPreference };
}
