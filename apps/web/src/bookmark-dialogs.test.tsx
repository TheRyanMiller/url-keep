// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { Bookmark } from "@url-keep/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteConfirmation } from "./Library";
import { SaveDialog } from "./SaveDialog";

const refresh = vi.fn();
const queue = vi.fn();

vi.mock("./session", () => ({
  useOffline: () => ({
    online: navigator.onLine, refresh,
    manager: { queue },
  }),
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
  it("shows readable post positions and removes only the selected save unless all are requested", () => {
    const onConfirm = vi.fn();
    const saves = [4, 1].map((position) => ({
      ...bookmark,
      id: "save-" + position,
      x: {
        post_id: "213359677214867885" + position, post_number: position, count: 7, group_id: "group",
        version: "version", expires_at: null, handle: "reader", name: "Reader", title: "One thread",
        article: false, words: 0, status: "ready" as const, partial: false,
      },
    }));
    const row = { ...saves[0], saves };
    render(<DeleteConfirmation bookmark={row} busy={false} error={null} onCancel={() => {}} onConfirm={onConfirm} />);
    const select = screen.getByRole("combobox", { name: "Remove" });
    expect(screen.getByRole("option", { name: /Post 4 of 7.*latest/ })).toBeVisible();
    expect(select).not.toHaveTextContent("213359677214867885");
    fireEvent.change(select, { target: { value: "save-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenLastCalledWith(["save-1"]);
    fireEvent.change(select, { target: { value: "all" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenLastCalledWith(["save-4", "save-1"]);
  });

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

    expect(screen.getByRole("dialog", { name: "Delete bookmark?" })).toHaveAttribute("open");
    expect(screen.getByText(/An article worth reading/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("SaveDialog", () => {
  it("accepts a domain with a path and a custom title", async () => {
    render(<SaveDialog initialUrl="" initialTitle={null} shared={false} onClose={() => {}} />);
    const address = screen.getByRole("textbox", { name: "Page address" });
    fireEvent.change(address, { target: { value: "example.com/path?q=1" } });
    fireEvent.click(screen.getByRole("button", { name: "Add title" }));
    const title = screen.getByRole("textbox", { name: "Title (optional)" });
    expect(title).toHaveFocus();
    fireEvent.change(title, { target: { value: "  Field notes  " } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(queue).toHaveBeenCalledWith([{ kind: "save", input: {
      url: "https://example.com/path?q=1", saved_via: "web", title: "Field notes",
    } }]);
  });

  it("extracts one pasted link, clears it, and focuses the address after invalid input", () => {
    render(<SaveDialog initialUrl="" initialTitle={null} shared={false} onClose={() => {}} />);
    const address = screen.getByRole("textbox");
    fireEvent.paste(address, { clipboardData: { getData: () => "Read this (https://example.org/story)." } });
    expect(address).toHaveValue("https://example.org/story");
    fireEvent.click(screen.getByRole("button", { name: "Clear URL" }));
    expect(address).toHaveValue("");
    expect(address).toHaveFocus();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    for (const value of ["no address", "ftp://example.org", "https://a:b@example.org", "https://a.org/ https://b.org"]) {
      fireEvent.change(address, { target: { value } });
      save.focus();
      fireEvent.click(save);
      expect(screen.getByRole("alert")).toBeVisible();
      expect(address).toHaveFocus();
      expect(queue).not.toHaveBeenCalled();
    }
  });

  it("accepts a shared link in airplane mode", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    queue.mockResolvedValueOnce(undefined);
    const close = vi.fn();
    render(<SaveDialog initialUrl={bookmark.url} initialTitle="Story" shared onClose={close} />);
    expect(screen.getByRole("textbox")).toBeEnabled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(queue).toHaveBeenCalledWith([{ kind: "save", input: {
      url: bookmark.url, saved_via: "mobile_web", title: "Story",
    } }]);
    expect(close).toHaveBeenCalledOnce();
  });
  it("refreshes a successful save without navigating again after Back", async () => {
    let finish!: () => void;
    queue.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const close = vi.fn();
    const view = render(
      <SaveDialog initialUrl={bookmark.url} initialTitle="Story" shared onClose={close} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(queue).toHaveBeenCalledWith([{ kind: "save", input: {
      url: bookmark.url,
      title: "Story",
      saved_via: "mobile_web",
    } }]);
    view.unmount();
    await act(finish);
    expect(refresh).toHaveBeenCalledWith(true);
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps a rejected save editable and drops the supplied title if the URL changes", async () => {
    queue.mockRejectedValueOnce(new Error("couldn’t save"));
    const close = vi.fn();
    render(<SaveDialog initialUrl={bookmark.url} initialTitle="Story" shared onClose={close} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://example.org/new" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t save");
    expect(screen.getByRole("textbox")).toBeEnabled();
    expect(queue).toHaveBeenCalledWith([{ kind: "save", input: {
      url: "https://example.org/new",
      title: undefined,
      saved_via: "mobile_web",
    } }]);
    expect(close).not.toHaveBeenCalled();
  });
});
