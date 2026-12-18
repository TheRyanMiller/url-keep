import { useSyncExternalStore } from "react";

// What is in the player, for the screens outside it. The player's own code loads apart from the
// app, so the list reads this small record and never the player itself.

export type NowPlaying = { bookmarkId: string; playing: boolean };
export type ListeningProgress = { time: number; duration: number };

let current: NowPlaying | null = null;
let progress: ListeningProgress = { time: 0, duration: 0 };
const listeners = new Set<() => void>();
const progressListeners = new Set<() => void>();

/** The player reports each change here. */
export function announce(bookmarkId: string | null, playing: boolean, time: number, duration: number) {
  const sounding = bookmarkId !== null && playing;
  if ((current?.bookmarkId ?? null) !== bookmarkId || (current?.playing ?? false) !== sounding) {
    current = bookmarkId === null ? null : { bookmarkId, playing: sounding };
    for (const listener of listeners) listener();
  }
  if (progress.time !== time || progress.duration !== duration) {
    progress = { time, duration };
    for (const listener of progressListeners) listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribeProgress(listener: () => void) {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

/** The save in the player, and whether it is sounding. Changes rarely. */
export function useNowPlaying(): NowPlaying | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** How far through it is. Changes several times a second, so only what shows it should ask. */
export function useListeningProgress(): ListeningProgress {
  return useSyncExternalStore(subscribeProgress, () => progress);
}
