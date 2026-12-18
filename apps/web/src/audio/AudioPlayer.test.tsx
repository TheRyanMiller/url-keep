// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { UrlKeepClient } from "@url-keep/api-client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  class OfflineAudioUnavailable extends Error {}
  return { loadVerifiedAudio: vi.fn(), OfflineAudioUnavailable };
});
vi.mock("./offline-audio", () => storage);

import { bindPrivateStorage } from "../offline/db";
import { AudioPlayer, formatPlaybackRate, formatPlaybackTime } from "./AudioPlayer";
import { close, getPlayback, listen, type Track } from "./playback";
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
  artist: null,
};
const positionKey = `url_keep_audio_position:reader:${track.narration.id}:${track.narration.sha256}`;

let media: ReturnType<typeof fakeMedia>;

async function playing() {
  await act(async () => {
    listen(track, client);
    await new Promise((resolve) => setTimeout(resolve));
    media.duration = 120;
    media.send("loadedmetadata");
  });
}

beforeEach(() => {
  bindPrivateStorage("reader");
  window.localStorage.clear();
  media = fakeMedia();
  storage.loadVerifiedAudio.mockReset().mockImplementation(async () => Uint8Array.from([1, 2, 3]).buffer);
});

afterEach(() => {
  cleanup();
  act(() => close());
  bindPrivateStorage(null);
  vi.restoreAllMocks();
});

describe("AudioPlayer", () => {
  it("formats durations and the shared playback rates compactly", () => {
    expect(formatPlaybackTime(0)).toBe("0:00");
    expect(formatPlaybackTime(65.9)).toBe("1:05");
    expect(formatPlaybackTime(3_665)).toBe("1:01:05");
    expect(formatPlaybackRate(1)).toBe("1×");
    expect(formatPlaybackRate(1.5)).toBe("1.5×");
  });

  it("shows the transport at once, with the length and saved place, while the recording loads", () => {
    window.localStorage.setItem(positionKey, JSON.stringify({ position: 65 }));
    storage.loadVerifiedAudio.mockReturnValueOnce(new Promise(() => {}));
    render(<AudioPlayer />);
    act(() => listen(track, client));

    expect(screen.getByRole("group", { name: "Article audio player" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Loading article audio" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Skip back 10 seconds" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Skip forward 10 seconds" })).toBeDisabled();
    const position = screen.getByRole("slider", { name: "Article audio position" });
    expect(position).toBeDisabled();
    expect(position).toHaveAttribute("aria-valuetext", "1:05 of 2:00");
  });

  it("plays, pauses, skips and remembers playback speed", async () => {
    render(<AudioPlayer />);
    await playing();

    fireEvent.click(screen.getByRole("button", { name: "Skip forward 10 seconds" }));
    expect(media.time).toBe(10);
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 10 });

    const pause = screen.getByRole("button", { name: "Pause article audio" });
    const symbol = pause.querySelector(".play-symbol");
    expect(symbol).toHaveAttribute("data-active", "true");
    fireEvent.click(pause);
    expect(getPlayback().playing).toBe(false);
    expect(symbol).toHaveAttribute("data-active", "false");
    fireEvent.click(screen.getByRole("button", { name: "Play article audio" }));
    expect(await screen.findByRole("button", { name: "Pause article audio" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Playback speed 1×" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "1.5×" }));
    expect(media.element?.playbackRate).toBe(1.5);
    expect(window.localStorage.getItem("url_keep_audio_rate")).toBe("1.5");
    expect(screen.getByRole("button", { name: "Playback speed 1.5×" })).toBeInTheDocument();
  });

  it("adds a full turn per skip in the direction of the seek, keeping the number upright", async () => {
    render(<AudioPlayer />);
    await playing();
    const forward = screen.getByRole("button", { name: "Skip forward 10 seconds" });
    const back = screen.getByRole("button", { name: "Skip back 10 seconds" });
    fireEvent.click(forward);
    fireEvent.click(forward);
    fireEvent.click(back);
    expect(media.time).toBe(10);
    expect(forward.querySelector(".skip-arrow")).toHaveStyle({ transform: "rotate(720deg)" });
    expect(back.querySelector(".skip-arrow")).toHaveStyle({ transform: "rotate(-360deg)" });
    expect(back.querySelector(".skip-arrow")).not.toHaveTextContent("10");
    expect(back).toHaveTextContent("10");
  });

  it("supports keyboard selection and returns focus to playback speed", async () => {
    render(<AudioPlayer />);
    await playing();
    const button = screen.getByRole("button", { name: "Playback speed 1×" });
    fireEvent.keyDown(button, { key: "ArrowDown" });
    const choices = screen.getAllByRole("menuitemradio");
    expect(choices[0]).toHaveFocus();
    fireEvent.keyDown(choices[0]!, { key: "End" });
    expect(choices.at(-1)).toHaveFocus();
    fireEvent.keyDown(choices.at(-1)!, { key: "Escape" });
    expect(button).toHaveFocus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.getByRole("menuitemradio", { checked: true })).toHaveFocus();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "1.5×" }));
    expect(button).toHaveFocus();
    expect(media.element?.playbackRate).toBe(1.5);
  });

  it("previews a drag on the timeline and moves the recording when it ends", async () => {
    render(<AudioPlayer />);
    await playing();
    const position = screen.getByRole("slider", { name: "Article audio position" });

    fireEvent.change(position, { target: { value: "75" } });
    expect(position).toHaveAttribute("aria-valuetext", "1:15 of 2:00");
    expect(document.querySelector(".scrub-preview")).toHaveTextContent("1:15");
    // The recording keeps playing where it was until the thumb is let go.
    expect(media.time).toBe(0);

    fireEvent.pointerUp(position);
    expect(document.querySelector(".scrub-preview")).toBeNull();
    expect(media.time).toBe(75);
    expect(JSON.parse(window.localStorage.getItem(positionKey)!)).toEqual({ position: 75 });
  });

  it("discards a canceled scrub without seeking or saving the provisional position", async () => {
    render(<AudioPlayer />);
    await playing();
    const slider = screen.getByRole("slider");
    act(() => media.advance(42));
    fireEvent.change(slider, { target: { value: "81" } });
    fireEvent.pointerCancel(slider);
    fireEvent.pointerUp(slider);
    expect(slider).toHaveAttribute("aria-valuetext", "0:42 of 2:00");
    expect(media.time).toBe(42);
    expect(document.querySelector(".scrub-preview")).toBeNull();
  });

  it("moves in useful steps from the keyboard", async () => {
    render(<AudioPlayer />);
    await playing();
    const position = screen.getByRole("slider", { name: "Article audio position" });
    act(() => media.advance(40));

    fireEvent.keyDown(position, { key: "ArrowRight" });
    expect(media.time).toBe(45);
    fireEvent.keyDown(position, { key: "PageDown" });
    expect(media.time).toBe(15);
    fireEvent.keyDown(position, { key: "Home" });
    expect(media.time).toBe(0);
    fireEvent.keyDown(position, { key: "End" });
    expect(media.time).toBe(120);
  });

  it("offers a retry in place of play when the recording cannot be had", async () => {
    storage.loadVerifiedAudio.mockRejectedValueOnce(new storage.OfflineAudioUnavailable());
    render(<AudioPlayer />);
    await act(async () => {
      listen(track, client);
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Audio wasn’t saved for offline use.");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry article audio" }));
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(screen.getByRole("button", { name: "Pause article audio" })).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
