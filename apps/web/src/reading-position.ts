import { useLayoutEffect } from "react";
import {
  activeScope,
  getPrivateStorageGeneration,
  isPrivateStorageGenerationCurrent,
} from "./offline/db";

// Oldest first. An article ID identifies one exact copy, even after a re-save.
const LIMIT = 300;

function inProgress(ratio: unknown): ratio is number {
  return typeof ratio === "number" && ratio > 0.03 && ratio < 0.97;
}

export function readPositions(): Record<string, number> {
  const scope = activeScope();
  if (!scope) return {};
  try {
    const value = JSON.parse(localStorage.getItem("url_keep_reading:" + scope) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, ratio]) => inProgress(ratio))
        .slice(-LIMIT),
    ) as Record<string, number>;
  } catch {
    return {};
  }
}

function savePosition(id: string, ratio: number) {
  const scope = activeScope();
  if (!scope) return;
  const positions = readPositions();
  delete positions[id];
  if (inProgress(ratio)) positions[id] = ratio;
  const recent = Object.entries(positions).slice(-LIMIT);
  try {
    localStorage.setItem("url_keep_reading:" + scope, JSON.stringify(Object.fromEntries(recent)));
  } catch {
    // Reading works without local storage.
  }
}

function scrollRange() {
  return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
}

export function useReadingPosition(articleId: string | undefined, hash: string) {
  useLayoutEffect(() => {
    if (!articleId || !activeScope()) return;
    const generation = getPrivateStorageGeneration();
    if (!hash) window.scrollTo(0, Math.round((readPositions()[articleId] ?? 0) * scrollRange()));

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
