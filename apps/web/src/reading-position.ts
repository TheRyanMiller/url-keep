import { useLayoutEffect } from "react";
import {
  activeScope,
  getPrivateStorageGeneration,
  isPrivateStorageGenerationCurrent,
} from "./offline/db";

// Oldest first. An article ID identifies one exact copy, even after a re-save.
const LIMIT = 300;
const FINISHED_LIMIT = 1000;
// An article read to the end has no place to come back to, only the fact that it was read.
const FINISHED = 1;

function inProgress(ratio: unknown): ratio is number {
  return typeof ratio === "number" && ratio > 0.03 && ratio < 0.97;
}

function finished(ratio: unknown): ratio is number {
  return typeof ratio === "number" && ratio >= 0.97 && ratio <= FINISHED;
}

function readAll(): [string, number][] {
  const scope = activeScope();
  if (!scope) return [];
  try {
    const value = JSON.parse(localStorage.getItem("url_keep_reading:" + scope) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    return Object.entries(value).filter(
      (entry): entry is [string, number] => inProgress(entry[1]) || finished(entry[1]),
    );
  } catch {
    return [];
  }
}

export function readPositions(all = readAll()): Record<string, number> {
  return Object.fromEntries(
    all
      .filter(([, ratio]) => inProgress(ratio))
      .slice(-LIMIT),
  );
}

/** The articles read to the end on this device. */
export function readFinished(all = readAll()): Set<string> {
  return new Set(
    all
      .filter(([, ratio]) => finished(ratio))
      .map(([id]) => id),
  );
}

export function readProgress() {
  const all = readAll();
  return { positions: readPositions(all), finished: readFinished(all) };
}

/** A deliberate change in the list can reset a finished copy, unlike simply scrolling up. */
export function setArticleRead(id: string, read: boolean) {
  return savePosition(id, read ? FINISHED : 0, true);
}

function savePosition(id: string, ratio: number, explicit = false) {
  const scope = activeScope();
  if (!scope) return false;
  const all = readAll();
  const was = all.find(([key]) => key === id)?.[1];
  const rest = all.filter(([key]) => key !== id);
  // Going back to the top of a finished article leaves it finished.
  if (inProgress(ratio)) rest.push([id, ratio]);
  else if (ratio >= 0.97 || (!explicit && finished(was))) rest.push([id, FINISHED]);
  const recent = [
    ...rest.filter(([, kept]) => finished(kept)).slice(-FINISHED_LIMIT),
    ...rest.filter(([, kept]) => inProgress(kept)).slice(-LIMIT),
  ];
  try {
    localStorage.setItem("url_keep_reading:" + scope, JSON.stringify(Object.fromEntries(recent)));
    return true;
  } catch {
    return false;
  }
}

function scrollRange() {
  return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
}

// Keep the passage just below the preferences panel in view as the text reflows.
// Hit testing avoids measuring every paragraph of a long article.
export function holdReadingPlace() {
  if (window.scrollY < 60 || !document.elementsFromPoint) return;
  const x = window.innerWidth / 2;
  const y = Math.min(window.innerHeight * 0.4, 360);
  for (const offset of [0, 24, -24]) {
    const block = document.elementsFromPoint(x, y + offset).find(node =>
      node.matches(".reader-shell :is(p, li, blockquote, pre, figure, img, h1, h2, h3, .x-text)"),
    );
    if (!block) continue;
    const before = block.getBoundingClientRect();
    // In a very long paragraph, keep the same fraction of the block on screen.
    const fraction = before.height > window.innerHeight / 2 ? (y - before.top) / before.height : 0;
    requestAnimationFrame(() => {
      if (!block.isConnected) return;
      const after = block.getBoundingClientRect();
      const shift = after.top - before.top + fraction * (after.height - before.height);
      if (Math.abs(shift) >= 0.5) window.scrollBy(0, shift);
    });
    break;
  }
}

export function useReadingPosition(articleId: string | undefined, hash: string) {
  useLayoutEffect(() => {
    if (!articleId || !activeScope()) return;
    const generation = getPrivateStorageGeneration();
    if (!hash) {
      const position = readPositions()[articleId];
      // Only a resumed article needs to lay out the entire document before the first paint.
      window.scrollTo(0, position ? Math.round(position * scrollRange()) : 0);
    }

    let timer = 0;
    let pending: number;
    const flush = () => {
      if (!timer) return;
      window.clearTimeout(timer);
      timer = 0;
      if (isPrivateStorageGenerationCurrent(generation)) savePosition(articleId, pending);
    };
    const scroll = () => {
      const range = scrollRange();
      if (!range) return;
      pending = window.scrollY / range;
      if (!timer) timer = window.setTimeout(flush, 400);
    };
    const visibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visibility);
      flush();
    };
  }, [articleId, hash]);
}
