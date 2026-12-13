// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { ApiError } from "@url-keep/api-client";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSharing, type Shareable } from "./share";

const refresh = vi.fn();
const client = { enableBookmarkShare: vi.fn(), disableBookmarkShare: vi.fn() };
const session = { sharing: true, online: true };

vi.mock("./session", () => ({
  useAuth: () => ({ client, instance: { capabilities: { public_sharing: session.sharing } } }),
  useOffline: () => ({ online: session.online, refresh }),
}));

// Each test gets its own save: links published in a tab are remembered until the next sync.
let story: Shareable;
const base: Shareable = {
  id: "",
  title: "Harbor ferries add night service",
  url: "https://example.com/ferries",
  share_url: null,
  extraction_status: "complete",
  articleId: "copy-1",
  preview: false,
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
      {sharing.notice}
    </>
  );
}

let toasts: string[];
const writeText = vi.fn();
const record = (event: Event) => toasts.push((event as CustomEvent<{ text: string }>).detail.text);

beforeEach(() => {
  story = { ...base, id: crypto.randomUUID() };
  toasts = [];
  window.addEventListener("url-keep:toast", record);
  session.sharing = true;
  session.online = true;
  localStorage.clear();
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

  it("asks once per device before the first reader link, then publishes and copies it", async () => {
    client.enableBookmarkShare.mockResolvedValue({ item: { share_url: readerUrl } });
    const view = render(<Actions item={story} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    expect(screen.getByText(/including subscriber-only text/)).toBeVisible();
    expect(client.enableBookmarkShare).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole("button", { name: "share reader view" })[1]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(readerUrl));
    expect(client.enableBookmarkShare).toHaveBeenCalledWith(story.id, "copy-1");
    expect(toasts).toEqual(["reader link copied"]);
    expect(refresh).toHaveBeenCalledWith(true);

    const other = { ...story, id: crypto.randomUUID() };
    view.rerender(<Actions item={other} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(client.enableBookmarkShare).toHaveBeenCalledWith(other.id, "copy-1"));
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

  it("offers the reader view only for a full copy on a server that publishes", () => {
    const offered = (item: Shareable) => {
      const view = render(<Actions item={item} />);
      const found = !!screen.queryByRole("button", { name: "share reader view" });
      view.unmount();
      return found;
    };
    expect(offered(story)).toBe(true);
    expect(offered({ ...story, preview: true })).toBe(false);
    expect(offered({ ...story, extraction_status: "pending" })).toBe(false);
    expect(offered({ ...story, articleId: null })).toBe(false);
    session.online = false;
    expect(offered(story)).toBe(false);
    session.online = true;
    session.sharing = false;
    expect(offered(story)).toBe(false);
  });

  it("explains a refused publish and turns a link off", async () => {
    localStorage.setItem("url-keep:reader-link-notice", "1");
    client.enableBookmarkShare.mockRejectedValue(new ApiError(409, "preview_only", "Only a preview"));
    client.disableBookmarkShare.mockResolvedValue(undefined);
    render(<Actions item={story} />);
    fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
    await waitFor(() => expect(toasts).toEqual(["only a preview was saved"]));
    expect(writeText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "stop sharing" }));
    await waitFor(() => expect(toasts).toContain("reader link turned off"));
    expect(client.disableBookmarkShare).toHaveBeenCalledWith(story.id);
    expect(refresh).toHaveBeenCalledWith(true);
  });
});
