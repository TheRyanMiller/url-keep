// @vitest-environment jsdom
import type { UrlKeepClient } from "@url-keep/api-client";
import { ApiError } from "@url-keep/api-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  class OfflineAudioUnavailable extends Error {}
  return { loadVerifiedAudio: vi.fn(), OfflineAudioUnavailable };
});
vi.mock("./offline-audio", () => storage);

import { bindPrivateStorage } from "../offline/db";
import {
  close,
  getPlayback,
  listen,
  pause,
  play,
  restore,
  seek,
  setRate,
  skip,
  toggle,
  type Track,
} from "./playback";
import { fakeMedia } from "./test-media";

const client = {} as UrlKeepClient;
const track: Track = {
  bookmarkId: "bookmark-1",
  narration: {
    id: "00000000-0000-4000-8000-000000000001",
    article_id: "00000000-0000-4000-8000-000000000002",
    sha256: "a".repeat(64),
    byte_size: 3,
    duration_ms: 120_000,
  },
  title: "Example Article",
  artist: "Example Author",
};
const other: Track = {
  ...track,
  bookmarkId: "bookmark-2",
  narration: { ...track.narration, id: "00000000-0000-4000-8000-000000000003" },
  title: "Another Article",
};
const positionKey = `url_keep_audio_position:reader:${track.narration.id}:${track.narration.sha256}`;
const bytes = () => Uint8Array.from([1, 2, 3]).buffer;
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

let media: ReturnType<typeof fakeMedia>;
let handlers: Map<string, MediaSessionActionHandler | null>;

async function started(which = track) {
  listen(which, client);
  await settle();
  media.duration = which.narration.duration_ms / 1000;
  media.send("loadedmetadata");
}

beforeEach(() => {
  bindPrivateStorage("reader");
  window.localStorage.clear();
  media = fakeMedia();
  storage.loadVerifiedAudio.mockReset().mockImplementation(async () => bytes());
  handlers = new Map();
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true,
    value: {
      metadata: null,
      playbackState: "none",
      setActionHandler: (action: string, handler: MediaSessionActionHandler | null) =>
        handlers.set(action, handler),
      setPositionState: vi.fn(),
    },
  });
  vi.stubGlobal(
    "MediaMetadata",
    class {
      constructor(readonly init: MediaMetadataInit) {}
    },
  );
});

afterEach(() => {
  close();
  bindPrivateStorage(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the app's audio player", () => {
  it("starts from one tap once the recording arrives, however long that takes", async () => {
    let arrive!: (value: ArrayBuffer) => void;
    storage.loadVerifiedAudio.mockImplementationOnce(
      (_client, _bookmark, _narration, onProgress: (fraction: number) => void) => {
        onProgress(0.5);
        return new Promise<ArrayBuffer>((resolve) => (arrive = resolve));
      },
    );
    listen(track, client);

    // The tap itself readies the element, so Safari lets it start later without another one.
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(1);
    expect(getPlayback()).toMatchObject({ status: "loading", starting: true, progress: 0.5, duration: 120 });
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    arrive(bytes());
    await settle();
    expect(getPlayback()).toMatchObject({ status: "ready", playing: true, starting: false, progress: null });
    expect(media.element?.getAttribute("src")).toBe("blob:verified-audio");
    expect(navigator.mediaSession.playbackState).toBe("playing");
    expect((navigator.mediaSession.metadata as unknown as { init: MediaMetadataInit }).init).toMatchObject({
      title: "Example Article",
      artist: "Example Author",
    });
  });

  it("does not start a recording the reader paused while it loaded", async () => {
    let arrive!: (value: ArrayBuffer) => void;
    storage.loadVerifiedAudio.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    listen(track, client);
    toggle();
    arrive(bytes());
    await settle();

    expect(getPlayback()).toMatchObject({ status: "ready", playing: false, starting: false });
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("ignores a recording that arrives after the reader chose another", async () => {
    let arrive!: (value: ArrayBuffer) => void;
    storage.loadVerifiedAudio.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    listen(track, client);
    await started(other);
    arrive(bytes());
    await settle();

    expect(getPlayback().track).toBe(other);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("resumes where the reader stopped and keeps the place as it plays", async () => {
    window.localStorage.setItem(positionKey, JSON.stringify({ position: 42 }));
    await started();
    expect(media.time).toBe(42);

    media.advance(44);
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 42 });
    media.advance(48);
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 48 });

    skip(10);
    expect(media.time).toBe(58);
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 58 });
    seek(500);
    expect(media.time).toBe(120);
  });

  it("saves the last few seconds when the page is hidden or closed", async () => {
    await started();
    media.advance(33);
    media.time = 36;
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 36 });

    media.time = 38;
    close();
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 38 });
    expect(getPlayback().track).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:verified-audio");
  });

  it("never overwrites the saved place before the recording is at it", async () => {
    window.localStorage.setItem(positionKey, JSON.stringify({ position: 42 }));
    listen(track, client);
    await settle();
    // A browser that ignores an early position reports the start until it has loaded.
    media.advance(0);
    close();
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 42 });
  });

  it("rests at the start when the recording ends", async () => {
    window.localStorage.setItem(positionKey, JSON.stringify({ position: 42 }));
    await started();
    media.time = 120;
    media.send("ended");

    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(media.time).toBe(0);
    expect(getPlayback()).toMatchObject({ status: "ready", playing: false });
    expect(window.localStorage.getItem(positionKey)).toBeNull();
    expect(window.localStorage.getItem("url_keep_audio_track:reader")).toBeNull();
  });

  it("offers a replay at its new position after reopening the app", async () => {
    await started();
    media.time = 120;
    media.send("ended");
    await play();
    media.advance(32);
    pause();
    close(false);

    restore(client);
    expect(getPlayback()).toMatchObject({ track, status: "resting", playing: false });
    await play();
    await settle();
    media.send("loadedmetadata");
    expect(media.time).toBe(32);
  });

  it("answers the lock screen and headphone controls", async () => {
    await started();
    handlers.get("pause")!({ action: "pause" });
    expect(getPlayback().playing).toBe(false);
    expect(navigator.mediaSession.playbackState).toBe("paused");
    handlers.get("play")!({ action: "play" });
    await settle();
    expect(getPlayback().playing).toBe(true);

    media.advance(30);
    handlers.get("seekforward")!({ action: "seekforward" });
    expect(media.time).toBe(40);
    handlers.get("seekbackward")!({ action: "seekbackward", seekOffset: 15 });
    expect(media.time).toBe(25);
    handlers.get("seekto")!({ action: "seekto", seekTime: 90 });
    expect(media.time).toBe(90);
    expect(navigator.mediaSession.setPositionState).toHaveBeenLastCalledWith({
      duration: 120,
      playbackRate: 1,
      position: 90,
    });

    close();
    expect(handlers.get("play")).toBeNull();
    expect(navigator.mediaSession.metadata).toBeNull();
  });

  it("remembers the speed and applies it to each recording", async () => {
    await started();
    setRate(1.5);
    expect(media.element?.playbackRate).toBe(1.5);
    expect(window.localStorage.getItem("url_keep_audio_rate")).toBe("1.5");

    close();
    await started(other);
    expect(getPlayback().rate).toBe(1.5);
    expect(media.element?.defaultPlaybackRate).toBe(1.5);
  });

  it.each([
    ["NotAllowedError", "blocked", "playback_blocked"],
    ["AbortError", "interrupted", "interrupted"],
  ])("explains %s and retries a tap without another download", async (name, failure, code) => {
    media.refuse = new DOMException("private message", name);
    await started();
    expect(getPlayback()).toMatchObject({ status: "ready", playing: false, starting: false, failure, problem: { code } });
    expect(getPlayback().problem?.message).not.toContain("private message");

    media.refuse = null;
    toggle();
    await settle();
    expect(getPlayback().playing).toBe(true);
    expect(getPlayback().problem).toBeNull();
    expect(storage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
  });

  it("ignores a late rejection after pause or a different play request", async () => {
    let reject!: (error: DOMException) => void;
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => new Promise<void>((_, fail) => reject = fail));
    await started();
    pause();
    await play();
    reject(new DOMException("Old request", "NotAllowedError"));
    await settle();
    expect(getPlayback()).toMatchObject({ playing: true, starting: false, problem: null });
    expect(storage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
  });

  it("retries a rejected decoder start once and reports a persistent failure", async () => {
    media.refuse = new DOMException("Decoder", "NotSupportedError");
    await started();
    expect(storage.loadVerifiedAudio).toHaveBeenCalledTimes(2);
    expect(getPlayback()).toMatchObject({ status: "failed", starting: false, problem: { code: "decoder_failed" } });
  });

  it("reloads a recording the browser lost, once, at the same place", async () => {
    await started();
    media.advance(50);
    media.send("error");
    expect(getPlayback()).toMatchObject({ status: "loading", starting: true });
    await settle();
    media.send("loadedmetadata");
    expect(storage.loadVerifiedAudio).toHaveBeenCalledTimes(2);
    expect(getPlayback()).toMatchObject({ status: "ready", playing: true });
    expect(media.time).toBe(50);

    media.send("error");
    expect(getPlayback()).toMatchObject({ status: "failed", failure: "error", playing: false });
    expect(storage.loadVerifiedAudio).toHaveBeenCalledTimes(2);

    // Pressing play is the retry.
    await play();
    await settle();
    expect(getPlayback().status).toBe("ready");
  });

  it("tells apart the ways a recording can be unavailable", async () => {
    storage.loadVerifiedAudio.mockRejectedValueOnce(new storage.OfflineAudioUnavailable());
    listen(track, client);
    await settle();
    expect(getPlayback()).toMatchObject({ status: "failed", failure: "offline", starting: false });

    close();
    storage.loadVerifiedAudio.mockRejectedValueOnce(new ApiError(409, "audio_missing", "Missing", true));
    listen(track, client);
    await settle();
    expect(getPlayback().failure).toBe("missing");

    close();
    storage.loadVerifiedAudio.mockRejectedValueOnce(new ApiError(404, "not_found", "Gone"));
    listen(track, client);
    await settle();
    expect(getPlayback().failure).toBe("gone");
  });

  it("offers the last recording again on the next visit, loading it only on play", async () => {
    await started();
    media.advance(64);
    pause();
    // The page goes away without the player being closed.
    close(false);
    expect(getPlayback().track).toBeNull();
    storage.loadVerifiedAudio.mockClear();

    restore(client);
    expect(getPlayback()).toMatchObject({ track, status: "resting", playing: false, duration: 120 });
    expect(storage.loadVerifiedAudio).not.toHaveBeenCalled();

    toggle();
    await settle();
    media.send("loadedmetadata");
    expect(storage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
    expect(getPlayback()).toMatchObject({ status: "ready", playing: true });
    expect(media.time).toBe(64);

    // Closing the player is the reader's way of saying it is done with it.
    close();
    restore(client);
    expect(getPlayback().track).toBeNull();
  });

  it("stops as soon as the reader's library is no longer the one signed in", async () => {
    await started();
    media.advance(20);
    bindPrivateStorage(null);
    media.advance(21);

    expect(getPlayback().track).toBeNull();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 20 });
  });
});
