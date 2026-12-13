// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { Bookmark } from "@url-keep/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteConfirmation } from "./Library";
import { SaveDialog } from "./SaveDialog";

const refresh = vi.fn();
const client = {
  saveBookmark: vi.fn(),
};

vi.mock("./session", () => ({
  useAuth: () => ({ client, instance: { capabilities: { public_sharing: true } } }),
  useOffline: () => ({ online: true, refresh }),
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
  share_url: null,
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
  vi.clearAllMocks();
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

describe("SaveDialog", () => {
  it("refreshes a successful save without navigating again after Back", async () => {
    let finish!: () => void;
    client.saveBookmark.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ outcome: "preserved" });
      }),
    );
    const close = vi.fn();
    const view = render(
      <SaveDialog initialUrl={bookmark.url} initialTitle="Story" shared onClose={close} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(client.saveBookmark).toHaveBeenCalledWith({
      url: bookmark.url,
      title: "Story",
      saved_via: "mobile_web",
    });
    view.unmount();
    await act(finish);
    expect(refresh).toHaveBeenCalledWith(true);
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps a rejected save editable and drops the supplied title if the URL changes", async () => {
    client.saveBookmark.mockRejectedValueOnce(new Error("couldn’t save"));
    const close = vi.fn();
    render(<SaveDialog initialUrl={bookmark.url} initialTitle="Story" shared onClose={close} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.org/new" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t save");
    expect(screen.getByRole("textbox")).toBeEnabled();
    expect(client.saveBookmark).toHaveBeenCalledWith({
      url: "https://example.org/new",
      title: undefined,
      saved_via: "mobile_web",
    });
    expect(close).not.toHaveBeenCalled();
  });
});
