// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { ApiError } from "@url-keep/api-client";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSharing, type Shareable } from "./share";

const setShareUrl = vi.fn();
const client = { enableBookmarkShare: vi.fn(), disableBookmarkShare: vi.fn() };
const session = { sharing: true, online: true };

vi.mock("./session", () => ({
  useAuth: () => ({ client, instance: { capabilities: { public_sharing: session.sharing } } }),
  useOffline: () => ({ online: session.online, setShareUrl }),
}));

const story: Shareable = {
  id: "story-1",
  title: "Harbor ferries add night service",
  url: "https://example.com/ferries",
  share_url: null,
  extraction_status: "complete",
  articleId: "copy-1",
};
const readerUrl = "https://keep.example/s/" + "a".repeat(32);

function Actions({ item }: { item: Shareable }) {
  const sharing = useSharing();
  return (
    <>
      {sharing.canShareReaderView(item) && (
        <button onClick={() => sharing.shareReaderView(item)}>share reader view</button>
      )}
      <button onClick={() => sharing.shareOriginal(item)}>share original link</button>
      <button onClick={() => void sharing.stopSharing(item)}>stop sharing</button>
      {sharing.confirmation}
    </>
  );
}

let toasts: string[];
const writeText = vi.fn();
const record = (event: Event) => toasts.push((event as CustomEvent<{ text: string }>).detail.text);

beforeEach(() => {
  toasts = [];
  window.addEventListener("url-keep:toast", record);
  session.sharing = true;
  session.online = true;
  vi.stubGlobal("navigator", { clipboard: { writeText: writeText.mockResolvedValue(undefined) } });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: vi.fn(function showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    }),
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: vi.fn(function close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    }),
  });
});

afterEach(() => {
  window.removeEventListener("url-keep:toast", record);
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("one-tap sharing", () => {
  it("copies the original link on a computer and opens the share sheet on a phone", async () => {
    render(<Actions item={story} />);
    fireEvent.click(screen.getByRole("button", { name: "share original link" }));
    await waitFor(() => expect(toasts).toEqual(["link copied"]));
    expect(writeText).toHaveBeenCalledWith(story.url);

    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    fireEvent.click(screen.getByRole("button", { name: "share original link" }));
    await waitFor(() => expect(share).toHaveBeenCalledWith({ title: story.title, url: story.url }));
    expect(toasts).toEqual(["link copied"]);
  });

  it("asks before every new reader link, then publishes it, copies it and adds it to the library", async () => {
    client.enableBookmarkShare.mockResolvedValue({ item: { share_url: readerUrl } });
    const view = render(<Actions item={story} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    expect(screen.getByText(/including subscriber-only text/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(client.enableBookmarkShare).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    fireEvent.click(screen.getByRole("button", { name: "publish reader copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(readerUrl));
    expect(client.enableBookmarkShare).toHaveBeenCalledWith(story.id, "copy-1");
    expect(toasts).toEqual(["reader link copied"]);
    expect(setShareUrl).toHaveBeenCalledWith(story.id, story.articleId, readerUrl);

    view.rerender(<Actions item={{ ...story, id: "story-2" }} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    expect(screen.getByRole("dialog", { name: "publish reader copy?" })).toBeVisible();
    expect(client.enableBookmarkShare).toHaveBeenCalledTimes(1);
  });

  it("shares a live reader link at once, even offline, without asking or publishing", async () => {
    session.online = false;
    render(<Actions item={{ ...story, share_url: readerUrl }} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(readerUrl));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(client.enableBookmarkShare).not.toHaveBeenCalled();
    expect(toasts).toEqual(["link copied"]);
  });

  it("offers the reader view only for a complete copy on a server that publishes", () => {
    const offered = (item: Shareable) => {
      const view = render(<Actions item={item} />);
      const found = !!screen.queryByRole("button", { name: "share reader view" });
      view.unmount();
      return found;
    };
    expect(offered(story)).toBe(true);
    expect(offered({ ...story, extraction_status: "pending" })).toBe(false);
    expect(offered({ ...story, articleId: null })).toBe(false);
    session.online = false;
    expect(offered(story)).toBe(false);
    session.online = true;
    session.sharing = false;
    expect(offered(story)).toBe(false);
  });

  it("explains a refused publish and turns a link off", async () => {
    client.enableBookmarkShare.mockRejectedValue(new ApiError(409, "article_changed", "Changed"));
    client.disableBookmarkShare.mockResolvedValue(undefined);
    render(<Actions item={story} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    fireEvent.click(screen.getByRole("button", { name: "publish reader copy" }));
    await waitFor(() =>
      expect(toasts).toEqual(["the saved copy changed, open it and try again"]),
    );
    expect(writeText).not.toHaveBeenCalled();
    expect(setShareUrl).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "stop sharing" }));
    await waitFor(() => expect(toasts).toContain("reader link turned off"));
    expect(client.disableBookmarkShare).toHaveBeenCalledWith(story.id);
    expect(setShareUrl).toHaveBeenCalledWith(story.id, story.articleId, null);
  });
});
