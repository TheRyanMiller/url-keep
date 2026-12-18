import { useSyncExternalStore } from "react";

// Each style and the typeface it comes with.
export const styles = { press: "serif", classic: "mono", calm: "sans" } as const;
export type Style = keyof typeof styles;
export type Typeface = (typeof styles)[Style];
export const palettes = ["paper", "graphite", "sage", "atlantic", "plum"] as const;
export type Palette = (typeof palettes)[number];
export type ThemePreference = "system" | "light" | "dark";
export type ReaderTextSize = "s" | "m" | "l";
export type LineSpacing = "tight" | "normal" | "loose";

type Appearance = {
  preference: ThemePreference;
  palette: Palette;
  style: Style;
  typeface: Typeface;
  textSize: ReaderTextSize;
  spacing: LineSpacing;
  compact: boolean;
};

const keys = {
  preference: "url_keep_theme",
  palette: "url_keep_palette",
  style: "url_keep_style",
  typeface: "url_keep_typeface",
  textSize: "url_keep_reader_text_size",
  spacing: "url_keep_reader_spacing",
  compact: "url_keep_compact",
};

const system = window.matchMedia?.("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function read(): Appearance {
  try {
    const mode = localStorage.getItem(keys.preference);
    const preset = localStorage.getItem(keys.style);
    const style = preset === "classic" || preset === "calm" ? preset : "press";
    const palette = localStorage.getItem(keys.palette);
    const face = localStorage.getItem(keys.typeface);
    const size = localStorage.getItem(keys.textSize);
    const spacing = localStorage.getItem(keys.spacing);
    return {
      preference: mode === "light" || mode === "dark" ? mode : "system",
      palette: palettes.find((name) => name === palette) ?? "paper",
      style,
      typeface: face === "mono" || face === "serif" || face === "sans" ? face : styles[style],
      textSize: size === "s" || size === "l" ? size : "m",
      spacing: spacing === "tight" || spacing === "loose" ? spacing : "normal",
      compact: localStorage.getItem(keys.compact) === "true",
    };
  } catch {
    return {
      preference: "system",
      palette: "paper",
      style: "press",
      typeface: styles.press,
      textSize: "m",
      spacing: "normal",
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
  root.dataset.typeface = current.typeface;
  root.dataset.spacing = current.spacing;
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
      localStorage.setItem(keys[field], String(changes[field]));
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
    setStyle: (style: Style) => update({ style, typeface: styles[style] }),
    setTypeface: (typeface: Typeface) => update({ typeface }),
    setTextSize: (textSize: ReaderTextSize) => update({ textSize }),
    setSpacing: (spacing: LineSpacing) => update({ spacing }),
    resetTypography: () => update({ textSize: "m", spacing: "normal", typeface: styles[current.style] }),
    setCompact: (compact: boolean) => update({ compact }),
  };
}
