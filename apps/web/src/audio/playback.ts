import { ApiError, type UrlKeepClient } from "@url-keep/api-client";
import { readyNarrationSummarySchema, type ReadyNarrationSummary } from "@url-keep/shared";
import { useEffect, useSyncExternalStore } from "react";
import { activeScope } from "../offline/db";
import { announce } from "./now-playing";
import { loadVerifiedAudio, OfflineAudioUnavailable } from "./offline-audio";
import { audioProblem, type AudioProblem } from "./problems";

// One player for the whole app. Screens show it and steer it, and none of them owns it, so
// narration keeps going while the reader moves between articles, the list and settings.

export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];
export const SKIP_SECONDS = 10;

const RATE_KEY = "url_keep_audio_rate";
const POSITION_SAVE_INTERVAL_SECONDS = 5;
const POSITION_END_THRESHOLD_SECONDS = 10;

export type Track = {
  bookmarkId: string;
  narration: ReadyNarrationSummary;
  title: string;
  artist: string | null;
};

export type PlaybackFailure = "offline" | "missing" | "gone" | "error" | "blocked" | "interrupted";

export type Playback = {
  track: Track | null;
  // resting: known, but not in the player yet (carried over from the last visit).
  status: "resting" | "loading" | "ready" | "failed";
  // How much of a download has arrived. Null when nothing is downloading.
  progress: number | null;
  playing: boolean;
  // Playback starts, or resumes, as soon as it can.
  starting: boolean;
  duration: number;
  rate: PlaybackRate;
  failure: PlaybackFailure | null;
  problem: AudioProblem | null;
};

type NavigatorWithAudioSession = Navigator & { audioSession?: { type: string } };

function storedRate(): PlaybackRate {
  try {
    const value = Number(window.localStorage.getItem(RATE_KEY));
    return PLAYBACK_RATES.find((rate) => rate === value) ?? 1;
  } catch {
    return 1;
  }
}

function resting(): Playback {
  return {
    track: null,
    status: "resting",
    progress: null,
    playing: false,
    starting: false,
    duration: 0,
    rate: storedRate(),
    failure: null,
    problem: null,
  };
}

let state = resting();
let time = 0;
let audio: HTMLAudioElement | null = null;
let client: UrlKeepClient | null = null;
// The library the track belongs to. A different one means the reader signed out.
let scope: string | null = null;
let objectUrl: string | null = null;
// Each load gets a number, so a late answer for an earlier track is ignored.
let loads = 0;
let playAttempts = 0;
// The player holds the recording at the right place, so its clock is the one to trust and save.
let positioned = false;
let recovered = false;
let lastSaved = 0;
const listeners = new Set<() => void>();
const timeListeners = new Set<() => void>();

// The list marks the save that is in the player, without loading the player to find out.
function report() {
  announce(state.track?.bookmarkId ?? null, state.playing, time, state.duration);
}

function set(changes: Partial<Playback>) {
  state = { ...state, ...changes };
  report();
  for (const listener of listeners) listener();
}

function setTime(next: number) {
  if (next === time) return;
  time = next;
  report();
  for (const listener of timeListeners) listener();
}

export function trackIdentity(track: Track): string {
  return `${track.narration.id}:${track.narration.sha256}`;
}

function positionKey(track: Track) {
  return `url_keep_audio_position:${scope}:${trackIdentity(track)}`;
}

function trackKey(library: string) {
  return "url_keep_audio_track:" + library;
}

function savedPosition(track: Track): number {
  try {
    const stored = JSON.parse(window.localStorage.getItem(positionKey(track)) ?? "null") as {
      position?: unknown;
    } | null;
    const position = Number(stored?.position);
    const duration = track.narration.duration_ms / 1000;
    if (Number.isFinite(position) && position > 0 && position < duration - POSITION_END_THRESHOLD_SECONDS)
      return position;
  } catch {
    // Playback position is best effort.
  }
  return 0;
}

function forgetPosition(track: Track) {
  try {
    window.localStorage.removeItem(positionKey(track));
  } catch {
    // Playback position is best effort.
  }
  lastSaved = 0;
}

function persistPosition(force = false) {
  const track = state.track;
  if (!track || !audio || !positioned || !scope || scope !== activeScope()) return;
  const position = audio.currentTime;
  if (!Number.isFinite(position)) return;
  if (position <= 0.5 || state.duration - position <= POSITION_END_THRESHOLD_SECONDS) {
    forgetPosition(track);
    return;
  }
  if (!force && Math.abs(position - lastSaved) < POSITION_SAVE_INTERVAL_SECONDS) return;
  try {
    window.localStorage.setItem(
      positionKey(track),
      JSON.stringify({ position: Math.round(position * 10) / 10 }),
    );
    lastSaved = position;
  } catch {
    // Playback position is best effort.
  }
}

function rememberTrack(track: Track | null) {
  if (!scope || scope !== activeScope()) return;
  try {
    if (track) window.localStorage.setItem(trackKey(scope), JSON.stringify(track));
    else window.localStorage.removeItem(trackKey(scope));
  } catch {
    // Picking up where the reader left off is best effort.
  }
}

function requestPlaybackAudioSession() {
  const audioSession = (navigator as NavigatorWithAudioSession).audioSession;
  if (!audioSession) return;
  try {
    // Keeps narration going with the ringer off and the screen locked on iPhone.
    audioSession.type = "playback";
  } catch {
    // Audio Session is still experimental outside WebKit.
  }
}

function describePosition() {
  if (!("mediaSession" in navigator) || !audio || state.status !== "ready") return;
  const duration = state.duration;
  if (!(duration > 0)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: state.rate,
      position: Math.min(duration, Math.max(0, audio.currentTime)),
    });
  } catch {
    // Position state is optional on older Safari releases.
  }
}

const mediaActions: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
  ["play", () => void play()],
  ["pause", () => pause()],
  ["stop", () => close()],
  ["seekbackward", (details) => skip(-(details.seekOffset ?? SKIP_SECONDS))],
  ["seekforward", (details) => skip(details.seekOffset ?? SKIP_SECONDS)],
  [
    "seekto",
    (details) => {
      if (typeof details.seekTime === "number") seek(details.seekTime);
    },
  ],
];

// The article's picture for the lock screen, once the list has found it.
let cover: { bookmarkId: string; url: string; src: string } | null = null;

function describeMetadata(track: Track) {
  if (!("mediaSession" in navigator) || !("MediaMetadata" in window)) return;
  const picture = cover?.bookmarkId === track.bookmarkId ? cover : null;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title.trim() || "Article audio",
    artist: track.artist?.trim() || "url-keep",
    album: "url-keep",
    artwork: picture
      ? [{ src: picture.src, ...(picture.src === picture.url ? {} : { sizes: "512x512", type: "image/jpeg" }) }]
      : [192, 512].map((size) => ({
          src: new URL(`/icons/icon-${size}.png`, window.location.origin).href,
          sizes: `${size}x${size}`,
          type: "image/png",
        })),
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.referrerPolicy = "no-referrer";
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

// The picture cropped square, with the app's mark on a small tile in its lower corner. A picture
// its site won't let the page draw is shown as it is.
async function compose(url: string): Promise<string> {
  try {
    const [picture, mark] = await Promise.all([loadImage(url), loadImage("/icons/icon-192.png")]);
    const side = 512;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    const context = canvas.getContext("2d");
    if (!context || !picture.naturalWidth || !picture.naturalHeight) return url;
    const fill = Math.max(side / picture.naturalWidth, side / picture.naturalHeight);
    const width = picture.naturalWidth * fill;
    const height = picture.naturalHeight * fill;
    context.drawImage(picture, (side - width) / 2, (side - height) / 2, width, height);
    // Clear of the corner the lock screen rounds off.
    const tile = side * 0.22;
    const at = side * 0.72;
    const shape = () => {
      context.beginPath();
      context.roundRect(at, at, tile, tile, tile * 0.225);
    };
    context.save();
    context.shadowColor = "rgba(0, 0, 0, 0.35)";
    context.shadowBlur = side * 0.03;
    context.shadowOffsetY = side * 0.006;
    shape();
    context.fillStyle = "#fff";
    context.fill();
    context.restore();
    shape();
    context.clip();
    context.drawImage(mark, at, at, tile, tile);
    return canvas.toDataURL("image/jpeg", 0.86);
  } catch {
    return url;
  }
}

/** The article's picture on the lock screen, with the app's mark in its corner. */
export function showPicture(bookmarkId: string, url: string) {
  if (cover?.bookmarkId === bookmarkId && cover.url === url) return;
  void compose(url).then((src) => {
    const track = state.track;
    if (track?.bookmarkId !== bookmarkId) return;
    cover = { bookmarkId, url, src };
    describeMetadata(track);
  });
}

// The lock screen, headphones and the system media controls drive the same player.
function describeTrack(track: Track | null) {
  if (!("mediaSession" in navigator)) return;
  const session = navigator.mediaSession;
  for (const [action, handler] of mediaActions) {
    try {
      session.setActionHandler(action, track ? handler : null);
    } catch {
      // Media Session actions vary by browser and Safari release.
    }
  }
  if (!track) {
    cover = null;
    session.metadata = null;
    session.playbackState = "none";
    return;
  }
  describeMetadata(track);
  session.playbackState = "paused";
}

function engine(): HTMLAudioElement {
  if (audio) return audio;
  const element = new Audio();
  element.preload = "auto";
  audio = element;

  element.addEventListener("loadedmetadata", () => {
    if (!objectUrl) return;
    const duration = Number.isFinite(element.duration) ? element.duration : state.duration;
    // Start where the timeline already points: the saved place, or where a broken player stopped.
    if (!positioned && time > 0 && time < duration && Math.abs(element.currentTime - time) > 0.5)
      element.currentTime = time;
    positioned = true;
    lastSaved = time;
    if (duration !== state.duration) set({ duration });
    describePosition();
  });
  element.addEventListener("durationchange", () => {
    if (objectUrl && Number.isFinite(element.duration) && element.duration > 0)
      set({ duration: element.duration });
  });
  element.addEventListener("play", () => {
    if (!objectUrl) return;
    // Playing again after the end makes this the resumable recording again.
    rememberTrack(state.track);
    set({ playing: true, starting: false, failure: null, problem: null });
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    describePosition();
  });
  element.addEventListener("pause", () => {
    if (!objectUrl) return;
    set({ playing: false });
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    persistPosition(true);
    describePosition();
  });
  element.addEventListener("ended", () => {
    const track = state.track;
    if (!track || !objectUrl) return;
    forgetPosition(track);
    rememberTrack(null);
    // Rest at the start, ready to be heard again. Paused first: a finished player that is moved
    // back would otherwise start over on its own.
    element.pause();
    element.currentTime = 0;
    setTime(0);
    set({ playing: false, starting: false });
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  });
  element.addEventListener("timeupdate", () => {
    if (!objectUrl || !positioned) return;
    if (scope !== activeScope()) {
      close();
      return;
    }
    setTime(element.currentTime);
    persistPosition();
  });
  element.addEventListener("seeked", describePosition);
  element.addEventListener("ratechange", () => {
    // Safari returns to normal speed when a new recording loads.
    if (objectUrl && element.playbackRate === 1 && state.rate !== 1) element.playbackRate = state.rate;
    describePosition();
  });
  element.addEventListener("error", () => {
    if (objectUrl) recover();
  });

  // A page can be discarded while hidden without another chance to save.
  const save = () => persistPosition(true);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
  });
  return element;
}

function failureOf(caught: unknown): PlaybackFailure {
  if (caught instanceof OfflineAudioUnavailable) return "offline";
  if (caught instanceof ApiError && caught.code === "audio_missing") return "missing";
  if (caught instanceof ApiError && caught.status === 404 && caught.code === "not_found") return "gone";
  return "error";
}

function release() {
  playAttempts += 1;
  const element = engine();
  const url = objectUrl;
  objectUrl = null;
  element.pause();
  element.removeAttribute("src");
  // Called from a tap, this also lets Safari start the element later without another one.
  element.load();
  if (url) URL.revokeObjectURL(url);
}

function load(track: Track, source: UrlKeepClient) {
  const element = engine();
  const current = ++loads;
  release();
  set({ status: "loading", progress: null, playing: false, failure: null, problem: null });
  loadVerifiedAudio(source, track.bookmarkId, track.narration, (progress) => {
    if (current === loads && (progress === 1 || progress - (state.progress ?? 0) >= 0.01))
      set({ progress });
  }).then(
    (bytes) => {
      if (current !== loads) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
      element.defaultPlaybackRate = state.rate;
      element.src = objectUrl;
      // Before the recording has loaded, this sets where it will start.
      if (time > 0) element.currentTime = time;
      const starting = state.starting;
      // The whole recording is here, so it is ready whether or not the browser has opened it yet.
      set({ status: "ready", progress: null, failure: null });
      if (starting) void play();
    },
    (caught) => {
      if (current !== loads) return;
      const failure = failureOf(caught);
      set({
        status: "failed", progress: null, starting: false, failure,
        problem: audioProblem("download", failure === "offline" ? "offline" : caught),
      });
    },
  );
}

// A player left idle in the background can lose its recording. Fetch it once more from this device.
function recover() {
  const track = state.track;
  if (!track || !client) return;
  if (recovered) {
    loads += 1;
    release();
    set({
      status: "failed", progress: null, playing: false, starting: false, failure: "error",
      problem: audioProblem("play", "decoder_failed"),
    });
    return;
  }
  recovered = true;
  positioned = false;
  set({ starting: state.starting || state.playing });
  load(track, client);
}

/** Starts a recording, or returns to it. Call from the reader's tap so the browser lets it play. */
export function listen(track: Track, source: UrlKeepClient) {
  if (state.track && trackIdentity(state.track) === trackIdentity(track)) {
    client = source;
    void play();
    return;
  }
  persistPosition(true);
  client = source;
  scope = activeScope();
  positioned = false;
  recovered = false;
  requestPlaybackAudioSession();
  setTime(savedPosition(track));
  set({ track, starting: true, duration: track.narration.duration_ms / 1000 });
  describeTrack(track);
  rememberTrack(track);
  load(track, source);
}

/**
 * Brings back the recording left open on the last visit, paused where it stopped.
 * It loads only when the reader presses play.
 */
export function restore(source: UrlKeepClient) {
  const library = activeScope();
  if (state.track || !library) return;
  let track: Track;
  try {
    const stored = JSON.parse(window.localStorage.getItem(trackKey(library)) ?? "null");
    if (!stored) return;
    track = {
      bookmarkId: String(stored.bookmarkId),
      narration: readyNarrationSummarySchema.parse(stored.narration),
      title: String(stored.title),
      artist: typeof stored.artist === "string" ? stored.artist : null,
    };
  } catch {
    return;
  }
  scope = library;
  const position = savedPosition(track);
  if (!position) {
    // Nothing was heard, or it was heard to the end.
    rememberTrack(null);
    scope = null;
    return;
  }
  client = source;
  positioned = false;
  recovered = false;
  setTime(position);
  set({ ...resting(), track, duration: track.narration.duration_ms / 1000 });
}

export async function play() {
  const track = state.track;
  if (!track || !client) return;
  if (state.status === "resting" || state.status === "failed") {
    recovered = false;
    requestPlaybackAudioSession();
    describeTrack(track);
    rememberTrack(track);
    set({ starting: true });
    load(track, client);
    return;
  }
  if (state.status === "loading") {
    set({ starting: true });
    return;
  }
  if (state.playing) return;
  const element = engine();
  requestPlaybackAudioSession();
  element.playbackRate = state.rate;
  if (state.duration > 0 && element.currentTime >= state.duration - 0.25) element.currentTime = 0;
  const attempt = ++playAttempts;
  set({ starting: true, failure: null, problem: null });
  try {
    await element.play();
  } catch (caught) {
    // Ignore a superseded play, including an explicit pause during startup.
    if (attempt !== playAttempts || state.track !== track) return;
    const name = caught instanceof DOMException ? caught.name : "";
    if (name === "NotAllowedError" || name === "AbortError") {
      // Keep the verified audio loaded so the next tap calls play() synchronously.
      const blocked = name === "NotAllowedError";
      set({
        starting: false, playing: false, failure: blocked ? "blocked" : "interrupted",
        problem: audioProblem("play", blocked ? "playback_blocked" : "interrupted"),
      });
    } else recover();
  }
}

export function pause() {
  playAttempts += 1;
  set({ starting: false });
  if (state.status === "ready") engine().pause();
}

export function toggle() {
  if (state.playing || state.starting) pause();
  else void play();
}

export function seek(seconds: number) {
  if (state.status !== "ready" || !Number.isFinite(seconds)) return;
  const element = engine();
  const position = Math.min(state.duration, Math.max(0, seconds));
  element.currentTime = position;
  setTime(position);
  persistPosition(true);
}

export function skip(seconds: number) {
  if (state.status === "ready") seek((positioned ? engine().currentTime : time) + seconds);
}

export function setRate(rate: PlaybackRate) {
  set({ rate });
  if (audio) audio.defaultPlaybackRate = audio.playbackRate = rate;
  try {
    window.localStorage.setItem(RATE_KEY, String(rate));
  } catch {
    // Playback rate is best effort.
  }
  describePosition();
}

/**
 * Stops and puts the player away. The place in the recording is kept. With `forget` off, so is
 * the recording itself, to be offered again on the next visit.
 */
export function close(forget = true) {
  if (!state.track) return;
  persistPosition(true);
  if (forget) rememberTrack(null);
  loads += 1;
  release();
  describeTrack(null);
  client = null;
  scope = null;
  positioned = false;
  setTime(0);
  set(resting());
}

/** Puts away a recording that no longer exists, along with the place kept in it. */
export function discard() {
  const track = state.track;
  if (!track) return;
  positioned = false;
  forgetPosition(track);
  close();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribeTime(listener: () => void) {
  timeListeners.add(listener);
  return () => timeListeners.delete(listener);
}

export function getPlayback(): Playback {
  return state;
}

export function usePlayback(): Playback {
  return useSyncExternalStore(subscribe, getPlayback);
}

/** Seconds into the recording. Kept apart so only the timeline redraws as it advances. */
export function usePlaybackTime(): number {
  return useSyncExternalStore(subscribeTime, () => time);
}

let docks = 0;
const dockListeners = new Set<() => void>();

function subscribeDocks(listener: () => void) {
  dockListeners.add(listener);
  return () => dockListeners.delete(listener);
}

/** Marks the full player as on screen, so the compact one steps aside. */
export function useDock() {
  useEffect(() => {
    docks += 1;
    for (const listener of dockListeners) listener();
    return () => {
      docks -= 1;
      for (const listener of dockListeners) listener();
    };
  }, []);
}

export function useDocked(): boolean {
  return useSyncExternalStore(subscribeDocks, () => docks > 0);
}
