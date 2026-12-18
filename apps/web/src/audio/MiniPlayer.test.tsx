// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { UrlKeepClient } from "@url-keep/api-client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  class OfflineAudioUnavailable extends Error {}
  return { loadVerifiedAudio: vi.fn(), warmAudio: vi.fn(), OfflineAudioUnavailable };
});
vi.mock("./offline-audio", () => storage);

const session = vi.hoisted(() => ({
  auth: { user: { id: "reader-1" } as { id: string } | null, client: {} },
  offline: { initialized: true, syncVersion: 0, manager: { getArticle: vi.fn() } },
}));
vi.mock("../session", () => ({
  useAuth: () => session.auth,
  useOffline: () => session.offline,
}));

import { bindPrivateStorage } from "../offline/db";
import { AudioPlayer } from "./AudioPlayer";
import { MiniPlayer } from "./MiniPlayer";
import { close, getPlayback, listen, useDock, type Track } from "./playback";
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
const article = { id: track.narration.article_id, narration: track.narration };

let media: ReturnType<typeof fakeMedia>;

function Docked() {
  useDock();
  return <AudioPlayer />;
}

function Mini() {
  return <MiniPlayer location={useLocation()} />;
}

function renderMini(path = "/", docked = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      {docked ? <Docked /> : null}
      <Mini />
    </MemoryRouter>,
  );
}

async function start() {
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
  session.auth = { user: { id: "reader-1" }, client: {} };
  session.offline = { initialized: true, syncVersion: 0, manager: { getArticle: vi.fn().mockResolvedValue(article) } };
});

afterEach(() => {
  cleanup();
  act(() => close());
  bindPrivateStorage(null);
  vi.restoreAllMocks();
});

describe("MiniPlayer", () => {
  it("stays out of the way until something is playing, then leads back to the article", async () => {
    renderMini();
    expect(screen.queryByRole("region", { name: "Article audio" })).not.toBeInTheDocument();

    await start();
    expect(screen.getByRole("region", { name: "Article audio" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Example Article" })).toHaveAttribute("href", "/read/bookmark-1");

    fireEvent.click(screen.getByRole("button", { name: "Pause article audio" }));
    expect(getPlayback().playing).toBe(false);
    act(() => media.advance(30));
    expect(screen.getByRole("timer", { name: "Time remaining" })).toHaveTextContent("−1:30");
    fireEvent.click(screen.getByRole("button", { name: "Skip forward 10 seconds" }));
    expect(media.time).toBe(40);
    fireEvent.click(screen.getByRole("button", { name: "Skip back 10 seconds" }));
    expect(media.time).toBe(30);
    expect(getPlayback().playing).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Close audio player" }));
    expect(getPlayback().track).toBeNull();
    expect(screen.queryByRole("region", { name: "Article audio" })).not.toBeInTheDocument();
  });

  it("shows the article's picture, and the bars alone when there is none or it fails", async () => {
    const picture = "https://example.test/picture.jpg";
    session.offline.manager.getArticle.mockResolvedValue({ ...article, bookmark: { image_url: picture } });
    const { container } = renderMini();
    await start();
    const tile = container.querySelector(".mini-player-tile")!;
    const status = container.querySelector(".mini-player-status")!;

    // Until the picture arrives the tile holds its place with the bars.
    const image = await waitFor(() => tile.querySelector("img")!);
    expect(image).toHaveAttribute("src", picture);
    expect(image).toHaveAttribute("alt", "");
    expect(tile.querySelector(".bars")).toBeInTheDocument();
    expect(status.querySelector(".bars")).not.toBeInTheDocument();

    fireEvent.load(image);
    expect(tile.querySelector("img")).toHaveAttribute("data-loaded");
    expect(tile.querySelector(".bars")).not.toBeInTheDocument();
    expect(status.querySelector(".bars")).toBeInTheDocument();

    fireEvent.error(tile.querySelector("img")!);
    expect(tile.querySelector("img")).not.toBeInTheDocument();
    expect(tile.querySelector(".bars")).toBeInTheDocument();
    expect(status.querySelector(".bars")).not.toBeInTheDocument();
  });

  it("steps aside where the full player is on screen", async () => {
    renderMini("/read/bookmark-1", true);
    await start();
    expect(screen.getByRole("group", { name: "Article audio player" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Article audio" })).not.toBeInTheDocument();
  });

  it("stops when the save is deleted or its article is replaced", async () => {
    const view = renderMini();
    await start();
    expect(getPlayback().track).toBe(track);
    act(() => media.advance(45));
    const saved = () => Object.keys(window.localStorage).filter((key) => key.startsWith("url_keep_audio_position"));
    expect(saved()).toHaveLength(1);

    session.offline = {
      ...session.offline,
      syncVersion: 1,
      manager: { getArticle: vi.fn().mockResolvedValue(null) },
    };
    view.rerender(
      <MemoryRouter>
        <Mini />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getPlayback().track).toBeNull());
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(saved()).toHaveLength(0);
  });

  it("keeps a recording made moments ago, before the library has heard of it", async () => {
    session.offline.manager.getArticle.mockResolvedValue({ ...article, narration: null });
    renderMini();
    await start();
    await act(async () => Promise.resolve());
    expect(getPlayback()).toMatchObject({ track, playing: true });
  });

  it("pauses for a video", async () => {
    render(
      <MemoryRouter>
        <Link to="/watch/video-1">watch</Link>
        <Mini />
      </MemoryRouter>,
    );
    await start();
    expect(getPlayback().playing).toBe(true);

    fireEvent.click(screen.getByRole("link", { name: "watch" }));
    expect(getPlayback()).toMatchObject({ track, playing: false });
  });

  it("ends with the reader's session, keeping the place for the next sign-in", async () => {
    const view = renderMini();
    await start();
    act(() => media.advance(45));

    view.unmount();
    expect(getPlayback().track).toBeNull();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    expect(window.localStorage.getItem("url_keep_audio_track:reader")).not.toBeNull();
  });

  it("offers the recording left open on the last visit", async () => {
    await start();
    act(() => media.advance(45));
    act(() => close(false));

    renderMini();
    expect(screen.getByRole("link", { name: "Open Example Article" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play article audio" })).toBeInTheDocument();
    expect(getPlayback()).toMatchObject({ status: "resting", playing: false });
  });
});
