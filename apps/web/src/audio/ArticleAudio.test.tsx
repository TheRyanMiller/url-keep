// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { UrlKeepClient } from "@url-keep/api-client";
import { ApiError } from "@url-keep/api-client";
import type { Narration, ReadyNarrationSummary } from "@url-keep/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const audioStorage = vi.hoisted(() => {
  class OfflineAudioUnavailable extends Error {}
  return { loadVerifiedAudio: vi.fn(), warmAudio: vi.fn(), OfflineAudioUnavailable };
});

vi.mock("./offline-audio", () => audioStorage);

import { bindPrivateStorage } from "../offline/db";
import { ArticleAudio } from "./ArticleAudio";
import { close, getPlayback } from "./playback";
import { fakeMedia } from "./test-media";

const articleId = "00000000-0000-4000-8000-000000000002";
const narrationId = "00000000-0000-4000-8000-000000000001";
const summary: ReadyNarrationSummary = {
  id: narrationId,
  article_id: articleId,
  sha256: "a".repeat(64),
  byte_size: 3,
  duration_ms: 1_000,
};
const readyNarration: Narration = {
  id: narrationId,
  status: "ready",
  retryable: false,
  error_code: null,
  audio: {
    sha256: summary.sha256,
    byte_size: summary.byte_size,
    duration_ms: summary.duration_ms,
  },
};
const pendingNarration: Narration = {
  id: narrationId,
  status: "pending",
  retryable: false,
  error_code: null,
  audio: null,
};

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value,
  });
  window.dispatchEvent(new Event(value ? "online" : "offline"));
}

function makeClient(overrides: Partial<Record<
  "getNarration" | "requestNarration" | "retryNarration",
  ReturnType<typeof vi.fn>
>> = {}) {
  return {
    getNarration: overrides.getNarration ?? vi.fn(),
    requestNarration: overrides.requestNarration ?? vi.fn(),
    retryNarration: overrides.retryNarration ?? vi.fn(),
  } as unknown as UrlKeepClient;
}

function renderAudio(client: UrlKeepClient, initialNarration: ReadyNarrationSummary | null) {
  return render(
    <ArticleAudio
      articleId={articleId}
      bookmarkId="bookmark-1"
      client={client}
      initialNarration={initialNarration}
      title="Example Article"
    />,
  );
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));

beforeEach(() => {
  setOnline(true);
  setVisibility("visible");
  bindPrivateStorage("reader");
  window.localStorage.clear();
  fakeMedia();
  audioStorage.loadVerifiedAudio.mockReset().mockImplementation(
    async () => Uint8Array.from([1, 2, 3]).buffer,
  );
  audioStorage.warmAudio.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  act(() => close());
  bindPrivateStorage(null);
  vi.restoreAllMocks();
});

describe("ArticleAudio", () => {
  it("brings a ready recording over when the article opens and plays it on Listen", async () => {
    const getNarration = vi.fn();
    const client = makeClient({ getNarration });
    renderAudio(client, summary);

    expect(screen.getByRole("button", { name: "Listen to article audio" })).toBeInTheDocument();
    expect(getNarration).not.toHaveBeenCalled();
    expect(audioStorage.warmAudio).toHaveBeenCalledWith(client, "bookmark-1", summary);
    expect(audioStorage.loadVerifiedAudio).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    expect(screen.getByRole("group", { name: "Article audio player" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Article audio player" })).toContainElement(
      screen.getByRole("button", { name: "Close audio player" }),
    );
    await settle();
    expect(audioStorage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Pause article audio" })).toBeInTheDocument();
  });

  it("keeps playing across visibility and connectivity changes", async () => {
    const getNarration = vi.fn();
    renderAudio(makeClient({ getNarration }), summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    await settle();
    vi.mocked(HTMLMediaElement.prototype.pause).mockClear();

    act(() => setVisibility("hidden"));
    act(() => setOnline(false));
    act(() => setVisibility("visible"));
    act(() => setOnline(true));

    expect(getPlayback()).toMatchObject({ status: "ready", playing: true });
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(getNarration).not.toHaveBeenCalled();
    expect(audioStorage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it("keeps playing when the reader leaves the article, and finds the player again on return", async () => {
    const client = makeClient();
    const first = renderAudio(client, summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    await settle();
    vi.mocked(HTMLMediaElement.prototype.pause).mockClear();

    first.unmount();
    expect(getPlayback()).toMatchObject({ status: "ready", playing: true });
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();

    renderAudio(client, summary);
    expect(screen.getByRole("button", { name: "Pause article audio" })).toBeInTheDocument();
    expect(audioStorage.loadVerifiedAudio).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close audio player" }));
    expect(getPlayback().track).toBeNull();
    expect(screen.queryByRole("group", { name: "Article audio player" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Listen to article audio" })).toBeInTheDocument();
  });

  it("finishes a download and starts it while the page is hidden", async () => {
    let finishDownload!: (bytes: ArrayBuffer) => void;
    audioStorage.loadVerifiedAudio.mockImplementationOnce(
      () => new Promise<ArrayBuffer>((resolve) => {
        finishDownload = resolve;
      }),
    );
    renderAudio(makeClient(), summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    expect(screen.getByRole("button", { name: "Loading article audio" })).toBeInTheDocument();

    act(() => setVisibility("hidden"));
    await act(async () => finishDownload(Uint8Array.from([1, 2, 3]).buffer));

    expect(getPlayback()).toMatchObject({ status: "ready", playing: true });
    expect(audioStorage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
  });

  it("stops pending status work while hidden and checks once immediately on return", async () => {
    vi.useFakeTimers();
    const getNarration = vi.fn()
      .mockResolvedValueOnce({ item: pendingNarration })
      .mockResolvedValueOnce({ item: readyNarration });
    const client = makeClient({ getNarration });
    renderAudio(client, null);

    await act(async () => Promise.resolve());
    expect(getNarration).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Preparing audio…")).toBeInTheDocument();

    act(() => setVisibility("hidden"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(getNarration).toHaveBeenCalledTimes(1);

    act(() => setVisibility("visible"));
    await act(async () => Promise.resolve());
    expect(getNarration).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Listen to article audio" })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it.each([
    ["text_too_large", "This article exceeds the server’s text limit."],
    ["empty_text", "This article has no text to narrate."],
    ["unknown", "Audio could not be prepared."],
  ])("explains a rejected audio request (%s) without displaying server details", async (code, message) => {
    renderAudio(makeClient({
      getNarration: vi.fn().mockRejectedValue(new ApiError(404, "not_found", "Absent")),
      requestNarration: vi.fn().mockRejectedValue(new ApiError(422, code, "Private server details")),
    }), null);
    fireEvent.click(await screen.findByRole("button", { name: "Generate article audio" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByText("HTTP 422 · " + (code === "unknown" ? "generation_failed" : code))).toBeInTheDocument();
    expect(screen.queryByText("Private server details")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry generating article audio" })).toBeNull();
  });

  it("copies safe, timestamped details for failed checks without exposing the server's response", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      renderAudio(makeClient({
        getNarration: vi.fn().mockRejectedValue(new ApiError(503, "secret-server-code", "Private detail")),
      }), null);
      fireEvent.click(await screen.findByRole("button", { name: "Copy details" }));
      expect(writeText).toHaveBeenCalledTimes(1);
      const details = writeText.mock.calls[0][0];
      expect(details).toContain("Couldn’t check audio");
      expect(details).toMatch(/T\d\d:\d\d:\d\d\.\d{3}Z/);
      expect(details).toContain("HTTP 503 · check_failed");
      expect(details).not.toMatch(/secret|Private|Example Article|bookmark-1/);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("keeps a blocked start visible until the reader can play the loaded recording", async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException("Cannot play", "NotAllowedError"));
    renderAudio(makeClient(), summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    expect(await screen.findByText("playback_blocked")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Play article audio" }));
    await settle();
    expect(screen.queryByText("playback_blocked")).toBeNull();
    expect(getPlayback().playing).toBe(true);
    expect(audioStorage.loadVerifiedAudio).toHaveBeenCalledTimes(1);
  });

  it("explains a recording size failure alongside its explicit retry", async () => {
    const retryNarration = vi.fn().mockResolvedValue({ item: readyNarration });
    renderAudio(makeClient({
      getNarration: vi.fn().mockResolvedValue({
        item: { ...pendingNarration, status: "failed", error_code: "file_too_large", retryable: true },
      }),
      retryNarration,
    }), null);
    expect(await screen.findByText("The article or recording exceeds the narration service’s size limit.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry generating article audio" }));
    expect(await screen.findByRole("button", { name: "Listen to article audio" })).toBeInTheDocument();
    expect(retryNarration).toHaveBeenCalledTimes(1);
  });

  it("does not abort a user-initiated generation request when hidden", async () => {
    let finishRequest!: (value: { item: Narration }) => void;
    let requestSignal: AbortSignal | undefined;
    const requestNarration = vi.fn((_id: string, signal?: AbortSignal) => new Promise<{
      item: Narration;
    }>((resolve) => {
      requestSignal = signal;
      finishRequest = resolve;
    }));
    const getNarration = vi.fn().mockRejectedValue(
      new ApiError(404, "not_found", "Narration not found"),
    );
    const client = makeClient({ getNarration, requestNarration });
    renderAudio(client, null);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Generate article audio" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Generate article audio" }));
    act(() => setVisibility("hidden"));
    await act(async () => finishRequest({ item: readyNarration }));

    expect(requestNarration).toHaveBeenCalledTimes(1);
    expect(requestSignal?.aborted).toBe(false);
    expect(screen.getByRole("button", { name: "Listen to article audio" })).toBeInTheDocument();
  });

  it("resubmits submission_required at most once across visibility cycles", async () => {
    const getNarration = vi.fn()
      .mockRejectedValue(new ApiError(409, "submission_required", "Submit again", true));
    const requestNarration = vi.fn().mockResolvedValue({ item: pendingNarration });
    const client = makeClient({ getNarration, requestNarration });
    renderAudio(client, null);

    await waitFor(() => expect(requestNarration).toHaveBeenCalledTimes(1));
    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));
    await waitFor(() => expect(screen.getByText("Retry checking")).toBeInTheDocument());
    expect(requestNarration).toHaveBeenCalledTimes(1);
  });

  it("routes audio_missing to generation retry and network failures to loading retry", async () => {
    const client = makeClient();
    audioStorage.loadVerifiedAudio.mockRejectedValueOnce(
      new ApiError(409, "audio_missing", "Missing audio", true),
    );
    const first = renderAudio(client, summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Retry generating article audio" }))
        .toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Retry article audio" })).not.toBeInTheDocument();
    expect(screen.getByText("HTTP 409 · audio_missing")).toBeInTheDocument();
    expect(getPlayback().track).toBeNull();
    first.unmount();

    audioStorage.loadVerifiedAudio.mockRejectedValueOnce(
      new ApiError(0, "network_error", "Offline"),
    );
    renderAudio(client, summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Retry article audio" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Retry generating article audio" }))
      .not.toBeInTheDocument();
  });

  it("offers nothing to play offline when the recording is not on this device", async () => {
    setOnline(false);
    audioStorage.warmAudio.mockResolvedValue(false);
    renderAudio(makeClient(), summary);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Listen to article audio" })).not.toBeInTheDocument();
    });
    expect(audioStorage.loadVerifiedAudio).not.toHaveBeenCalled();
  });

  it("distinguishes disabled narration from a missing recording", async () => {
    const getNarration = vi.fn().mockRejectedValue(new ApiError(404, "disabled", "private"));
    renderAudio(makeClient({ getNarration }), null);
    expect(await screen.findByText("HTTP 404 · disabled")).toBeInTheDocument();
    expect(screen.queryByText("private")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate article audio" })).not.toBeInTheDocument();
  });

  it("keeps a missing download visible when a status refresh also returns 404", async () => {
    const absent = new ApiError(404, "not_found", "private");
    audioStorage.loadVerifiedAudio.mockRejectedValueOnce(absent);
    const getNarration = vi.fn().mockRejectedValue(absent);
    renderAudio(makeClient({ getNarration }), summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    expect(await screen.findByRole("button", { name: "Retry generating article audio" })).toBeInTheDocument();
    expect(screen.getByText("HTTP 404 · not_found")).toBeInTheDocument();
    expect(screen.queryByText("private")).not.toBeInTheDocument();
    expect(getNarration).toHaveBeenCalledTimes(1);
  });

  it("refreshes narration status once for a stale ready 404 and explains the failed tap", async () => {
    audioStorage.loadVerifiedAudio.mockRejectedValueOnce(
      new ApiError(404, "not_found", "Narration audio not found"),
    );
    const getNarration = vi.fn().mockResolvedValue({ item: readyNarration });
    renderAudio(makeClient({ getNarration }), summary);
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));

    await waitFor(() => expect(getNarration).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Listen to article audio" })).toBeInTheDocument();
    expect(screen.getByText("HTTP 404 · not_found")).toBeInTheDocument();
    expect(getNarration).toHaveBeenCalledTimes(1);
    expect(getPlayback().track).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Listen to article audio" }));
    await waitFor(() => expect(screen.queryByText("HTTP 404 · not_found")).not.toBeInTheDocument());
  });
});
