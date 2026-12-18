// @vitest-environment jsdom
import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";
import { ApiError } from "@url-keep/api-client";
import type { ManifestItem } from "@url-keep/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bindPrivateStorage,
  clearOfflineData,
  replaceOfflineManifest,
  type LibraryBookmark,
} from "./offline/db";
import { OfflineProvider, useOffline } from "./session";
import { useSharing } from "./share";

const readerUrl = "https://keep.example/s/" + "a".repeat(32);

// The account as the server has it. A reader link is one more change to sync.
const server = { revision: 1, shareUrl: null as string | null, reachable: true };
const saved = (): ManifestItem => ({
  bookmark: {
    id: "10000000-0000-4000-8000-000000000001",
    url: "https://example.com/ferries",
    normalized_url: "https://example.com/ferries",
    bucket: "reading",
    title: "Harbor ferries add night service",
    title_source: "client",
    image_url: null,
    site_name: null,
    saved_via: "web",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    extraction_status: "complete",
    share_url: server.shareUrl,
  },
  article: {
    id: "20000000-0000-4000-8000-000000000001",
    status: "complete",
    failure_code: null,
    title: "Harbor ferries add night service",
    word_count: 3,
    author: null,
    published_date: null,
    content_source: "server",
    preview: false,
    updated_at: "2026-01-01T00:00:00.000Z",
  },
  narration: null,
});
const client = {
  getSyncRevision: vi.fn(async () => {
    if (!server.reachable) throw new ApiError(503, "service_unavailable", "try later");
    return { revision: server.revision };
  }),
  getManifest: vi.fn(async () => ({ revision: server.revision, items: [saved()], next_cursor: null })),
  getArticleBody: vi.fn(async () => "<p>Night ferries.</p>"),
  enableBookmarkShare: vi.fn(async () => {
    server.shareUrl = readerUrl;
    server.revision += 1;
    return { item: { share_url: readerUrl } };
  }),
};

const auth = {
  client,
  user: { id: "reader" },
  instance: { capabilities: { public_sharing: true, narration: false } },
};

vi.mock("./identity", () => ({ AuthProvider: () => null, useAuth: () => auth }));

// One row, read from the offline store whenever the library changes, as the list and reader do.
function Row() {
  const offline = useOffline();
  const sharing = useSharing();
  const [item, setItem] = useState<LibraryBookmark>();
  useEffect(() => {
    void offline.manager.getBookmarks().then(([first]) => setItem(first));
  }, [offline.manager, offline.syncVersion]);
  // Wait out the sync that starts with the app, so each test sees only its own.
  if (!item || !offline.initialized) return null;
  return (
    <>
      <button onClick={() => sharing.shareReaderView(item)}>share reader view</button>
      {item.share_url && <button>stop sharing</button>}
      <button onClick={() => void offline.refresh()}>sync</button>
      {sharing.confirmation}
    </>
  );
}

const share = vi.fn();

async function publish() {
  render(
    <OfflineProvider>
      <Row />
    </OfflineProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "share reader view" }));
  fireEvent.click(screen.getByRole("button", { name: "publish reader copy" }));
  await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: readerUrl })));
}

beforeEach(async () => {
  Object.assign(server, { revision: 1, shareUrl: null, reachable: true });
  bindPrivateStorage("test");
  await clearOfflineData();
  await replaceOfflineManifest([saved()], server.revision);
  // A phone: the link goes to the share sheet, which the reader may close without sending.
  share.mockRejectedValue(new DOMException("closed", "AbortError"));
  vi.stubGlobal("navigator", { onLine: true, share });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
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
  vi.unstubAllGlobals();
});

it("keeps a new reader link in the library when the share sheet is closed and the refresh fails", async () => {
  client.enableBookmarkShare.mockImplementationOnce(async () => {
    server.reachable = false;
    return { item: { share_url: readerUrl } };
  });
  await publish();
  expect(await screen.findByRole("button", { name: "stop sharing" })).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t sync your list");

  fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
  await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.enableBookmarkShare).toHaveBeenCalledTimes(1);
});

it("stops handing out a reader link once a sync shows another device turned it off", async () => {
  await publish();
  expect(await screen.findByRole("button", { name: "stop sharing" })).toBeVisible();
  await waitFor(() => expect(client.getManifest).toHaveBeenCalledTimes(1));

  server.shareUrl = null;
  server.revision += 1;
  fireEvent.click(screen.getByRole("button", { name: "sync" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "stop sharing" })).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "share reader view" }));
  expect(screen.getByRole("dialog", { name: "publish reader copy?" })).toBeVisible();
  expect(share).toHaveBeenCalledTimes(1);
});
