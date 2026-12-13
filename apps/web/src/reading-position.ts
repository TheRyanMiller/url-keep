import { activeScope } from "./offline/db";

// Where the reader left off in each article, kept on this device. Positions are a
// fraction of the scrollable height so they survive a change of text size.
type Positions = Record<string, { ratio: number; at: number }>;

const LIMIT = 300;
const START = 0.03;
const END = 0.97;

function storageKey() {
  return "url_keep_reading:" + (activeScope() ?? "anonymous");
}

export function readPositions(): Positions {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey()) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Positions) : {};
  } catch {
    return {};
  }
}

export function getReadingPosition(id: string): number | null {
  const ratio = readPositions()[id]?.ratio;
  return typeof ratio === "number" && ratio > START && ratio < END ? ratio : null;
}

/** Forgets a position at either end, so finished articles reopen from the top. */
export function saveReadingPosition(id: string, ratio: number) {
  try {
    const positions = readPositions();
    if (!Number.isFinite(ratio) || ratio <= START || ratio >= END) {
      if (!(id in positions)) return;
      delete positions[id];
    } else {
      positions[id] = { ratio: Math.round(ratio * 1000) / 1000, at: Date.now() };
    }
    const kept = Object.entries(positions)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, LIMIT);
    window.localStorage.setItem(storageKey(), JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Reading position is best effort.
  }
}

export function currentScrollRatio() {
  const range = document.documentElement.scrollHeight - window.innerHeight;
  return range > 0 ? Math.min(1, Math.max(0, window.scrollY / range)) : 0;
}
