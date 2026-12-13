import { useSyncExternalStore } from "react";

// Each style and the typeface it comes with.
export const styles = { classic: "mono", press: "serif", calm: "sans" } as const;
export type Style = keyof typeof styles;
export type Typeface = (typeof styles)[Style];
export const palettes = ["graphite", "paper", "sage", "atlantic", "plum"] as const;
export type Palette = (typeof palettes)[number];
export type ThemePreference = "system" | "light" | "dark";

type Appearance = {
  preference: ThemePreference;
  palette: Palette;
  style: Style;
  // A face chosen apart from the style. Without one the face follows the style.
  typeface: Typeface | null;
  compact: boolean;
};

const keys = {
  preference: "url_keep_theme",
  palette: "url_keep_palette",
  style: "url_keep_style",
  typeface: "url_keep_typeface",
  compact: "url_keep_compact",
};

const system = window.matchMedia?.("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function read(): Appearance {
  try {
    const mode = localStorage.getItem(keys.preference);
    const preset = localStorage.getItem(keys.style);
    const palette = localStorage.getItem(keys.palette);
    const face = localStorage.getItem(keys.typeface);
    return {
      preference: mode === "light" || mode === "dark" ? mode : "system",
      palette: palettes.find((name) => name === palette) ?? "graphite",
      style: preset === "press" || preset === "calm" ? preset : "classic",
      typeface: face === "mono" || face === "serif" || face === "sans" ? face : null,
      compact: localStorage.getItem(keys.compact) === "true",
    };
  } catch {
    return {
      preference: "system",
      palette: "graphite",
      style: "classic",
      typeface: null,
      compact: false,
    };
  }
}

function resolve(choice: Appearance) {
  const { preference } = choice;
  const theme = preference === "system" ? (system?.matches ? "dark" : "light") : preference;
  return { ...choice, theme };
}

let current = resolve(read());

function apply(choice: Appearance) {
  current = resolve(choice);
  const root = document.documentElement;
  root.dataset.theme = current.theme;
  root.dataset.palette = current.palette;
  root.dataset.style = current.style;
  root.dataset.typeface = current.typeface ?? styles[current.style];
  // The browser's own bars take the page color, whichever scheme the system reports.
  const page = getComputedStyle(root).backgroundColor;
  for (const bar of document.querySelectorAll('meta[name="theme-color"]')) {
    bar.setAttribute("content", page);
  }
  listeners.forEach((listener) => listener());
}

function update(changes: Partial<Appearance>) {
  try {
    for (const field of Object.keys(changes) as (keyof Appearance)[]) {
      const value = changes[field];
      if (value === null) localStorage.removeItem(keys[field]);
      else localStorage.setItem(keys[field], String(value));
    }
  } catch {
    // Keep the change in memory even when storage is disabled.
  }
  apply({ ...current, ...changes });
}

function systemChanged() {
  if (current.preference === "system") apply(current);
}

function storageChanged(event: StorageEvent) {
  if (event.key === null || Object.values(keys).includes(event.key)) apply(read());
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    system?.addEventListener("change", systemChanged);
    window.addEventListener("storage", storageChanged);
    apply(read());
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    system?.removeEventListener("change", systemChanged);
    window.removeEventListener("storage", storageChanged);
  };
}

export function useTheme() {
  const appearance = useSyncExternalStore(subscribe, () => current);
  return {
    ...appearance,
    setPreference: (preference: ThemePreference) => update({ preference }),
    setPalette: (palette: Palette) => update({ palette }),
    setStyle: (style: Style) => update({ style }),
    setTypeface: (typeface: Typeface | null) => update({ typeface }),
    setCompact: (compact: boolean) => update({ compact }),
  };
}
