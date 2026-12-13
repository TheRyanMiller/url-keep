// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { Bookmark } from "@url-keep/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteConfirmation } from "./Library";
import { ShareDialog } from "./ShareDialog";

const client = {
  getBookmarkShare: vi.fn(),
  enableBookmarkShare: vi.fn(),
  disableBookmarkShare: vi.fn(),
};

vi.mock("./session", () => ({
  useAuth: () => ({ client, instance: { capabilities: { public_sharing: true } } }),
  useOffline: () => ({ online: true }),
}));

const bookmark = {
  id: "00000000-0000-4000-8000-000000000001",
  url: "https://example.com/article",
  normalized_url: "https://example.com/article",
  bucket: "reading",
  title: "An article worth reading",
  title_source: "client",
  image_url: null,
  site_name: "Example",
  saved_via: "web",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  extraction_status: "complete",
} satisfies Bookmark;

beforeEach(() => {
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
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DeleteConfirmation", () => {
  it("opens a clear modal and exposes explicit cancel and delete actions", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(
      <DeleteConfirmation
        bookmark={bookmark}
        busy={false}
        error={null}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByRole("dialog", { name: "delete bookmark?" })).toHaveAttribute("open");
    expect(screen.getByText(/An article worth reading/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("ShareDialog", () => {
  it("keeps the article private until a reader link is requested and allows revocation", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share });
    const url = "https://reader.example/s/example";
    client.getBookmarkShare.mockResolvedValue({ item: { share_url: null } });
    client.enableBookmarkShare.mockResolvedValue({ item: { share_url: url } });
    client.disableBookmarkShare.mockResolvedValue(undefined);
    const view = render(<ShareDialog articleId="copy-1" bookmark={bookmark} onClose={vi.fn()} />);

    const publish = await screen.findByRole("button", { name: "create public link" });
    fireEvent.click(screen.getByRole("button", { name: "share original link" }));
    expect(share).toHaveBeenCalledWith({ title: bookmark.title, url: bookmark.url });
    expect(client.enableBookmarkShare).not.toHaveBeenCalled();

    // An incoming sync while the dialog is open must not change consent.
    view.rerender(<ShareDialog articleId="copy-2" bookmark={bookmark} onClose={vi.fn()} />);
    fireEvent.click(publish);
    expect(await screen.findByLabelText("public reader link")).toHaveValue(url);
    expect(client.enableBookmarkShare).toHaveBeenCalledWith(bookmark.id, "copy-1");
    fireEvent.click(screen.getByRole("button", { name: "revoke" }));
    expect(await screen.findByText("public link revoked")).toBeVisible();
    expect(client.disableBookmarkShare).toHaveBeenCalledWith(bookmark.id);
    expect(screen.queryByLabelText("public reader link")).toBeNull();
  });
});
