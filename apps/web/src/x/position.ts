import { useLayoutEffect } from "react";
import {
  activeScope,
  getPrivateStorageGeneration,
  isPrivateStorageGenerationCurrent,
} from "../offline/db";

type Place = { post: string; offset: number };
// The sync notice above the sticky toolbar scrolls away when we jump.
const readingInset = () =>
  (document.querySelector(".reader-page-header")?.getBoundingClientRect().height ?? 60) + 14;

export function jumpTo(id: string) {
  if (!id) {
    window.scrollTo(0, 0);
    return;
  }
  const node = document.getElementById(id);
  if (!node) return;
  node.focus({ preventScroll: true });
  window.scrollTo(0, window.scrollY + node.getBoundingClientRect().top - readingInset());
}

function places(key: string): Record<string, Place> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") || {};
  } catch {
    return {};
  }
}

// A post ID survives insertion of earlier replies. A fraction within that post
// also gives long articles a useful position when type size or layout changes.
export function useXPosition(
  group: string | null,
  version: string | undefined,
  hash: string,
  single: boolean,
) {
  useLayoutEffect(() => {
    if (!group || !version || !activeScope() || single) return;
    const generation = getPrivateStorageGeneration();
    const key = "url_keep_x_position:" + activeScope();
    const saved = places(key)[group];
    const nodes = [...document.querySelectorAll<HTMLElement>(".x-post")];
    const target = saved && nodes.find((node) => node.id === saved.post);
    if (hash.startsWith("#post-")) jumpTo(hash.slice(1));
    else if (target && Number.isFinite(saved.offset)) {
      const rect = target.getBoundingClientRect();
      window.scrollTo(0, window.scrollY + rect.top + rect.height * saved.offset - readingInset());
    }
    let pending = 0;
    function flush() {
      window.clearTimeout(pending);
      pending = 0;
      if (!group || !isPrivateStorageGenerationCurrent(generation)) return;
      const all = places(key);
      const y = readingInset();
      const node = nodes.find((n) => n.getBoundingClientRect().bottom >= y);
      if (!node || !node.isConnected) return;
      const rect = node.getBoundingClientRect();
      delete all[group];
      if (
        window.scrollY > 30 &&
        window.scrollY + window.innerHeight < document.documentElement.scrollHeight - 10
      )
        all[group] = { post: node.id, offset: Math.max(0, (y - rect.top) / Math.max(rect.height, 1)) };
      try {
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-300))));
      } catch {
        /* Storage may be disabled. */
      }
    }
    function scroll() {
      if (!pending) pending = window.setTimeout(flush, 300);
    }
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("pagehide", flush);
      if (pending) flush();
    };
  }, [group, version, hash, single]);
}
