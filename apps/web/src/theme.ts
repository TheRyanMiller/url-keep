import { useSyncExternalStore } from "react";

// public/theme.js applies the same rules before first paint.
export type ThemePreference = "system" | "light" | "dark";
export type Theme = "light" | "dark";

const STORAGE_KEY = "url_keep_theme";
const LEGACY_READER_KEY = "url_keep_reader_theme";
const THEME_COLORS: Record<Theme, string> = { light: "#ffffff", dark: "#111111" };
const listeners = new Set<() => void>();

function systemQuery() {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;
}

// Holds the choice for this page view when storage is unavailable.
let unsaved: ThemePreference | null = null;

export function readThemePreference(): ThemePreference {
  if (unsaved) return unsaved;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
    // The dark reader used to be the only dark surface; keep that choice.
    if (stored === null && window.localStorage.getItem(LEGACY_READER_KEY) === "dark") return "dark";
  } catch {
    // Fall through to the system setting.
  }
  return "system";
}

export function resolveTheme(preference: ThemePreference = readThemePreference()): Theme {
  if (preference !== "system") return preference;
  return systemQuery()?.matches ? "dark" : "light";
}

export function applyTheme() {
  const theme = resolveTheme();
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
}

export function setThemePreference(preference: ThemePreference) {
  try {
    window.localStorage.setItem(STORAGE_KEY, preference);
    window.localStorage.removeItem(LEGACY_READER_KEY);
    unsaved = null;
  } catch {
    unsaved = preference;
  }
  applyTheme();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  const changed = () => {
    applyTheme();
    listener();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) changed();
  };
  const query = systemQuery();
  listeners.add(listener);
  query?.addEventListener?.("change", changed);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    query?.removeEventListener?.("change", changed);
    window.removeEventListener("storage", onStorage);
  };
}

function snapshot() {
  return `${readThemePreference()}:${document.documentElement.dataset.theme ?? resolveTheme()}`;
}

export function useTheme() {
  const [preference, theme] = useSyncExternalStore(subscribe, snapshot).split(":") as [
    ThemePreference,
    Theme,
  ];
  return { preference, theme, setPreference: setThemePreference };
}
