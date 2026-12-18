// @vitest-environment jsdom
import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { UrlKeepClient } from "@url-keep/api-client";
import type { ManifestItem, XThread } from "@url-keep/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveBookmarkDestination } from "../bookmark-destination";
import { sharedUrl } from "../SaveDialog";
import {
  bindPrivateStorage,
  clearOfflineData,
  getBodyCoverage,
  getOfflineDb,
  getOfflineReadableBookmarkIds,
  getPrivateStorageGeneration,
  putOfflineX,
  replaceOfflineManifest,
} from "../offline/db";
import { SyncManager } from "../offline/sync";
import { ReadingPost } from "./Content";
import XReader from "./XReader";
import { libraryRows, shelf } from "./library";

const story: XThread = {
  version: crypto.randomUUID(),
  earlier: false,
  later: false,
  checked_at: Date.now(),
  branches: [],
  posts: ["1", "2"].map((id, i) => ({
    id,
    name: "Name",
    handle: "test",
    author_id: "9",
    parent: i ? "1" : null,
    media: [],
    sensitive: false,
    preview: false,
    published: "2026-01-01",
    parts: [{ text: "A full post\n\nAnother paragraph" }],
  })),
  images: { "https://pbs.twimg.com/media/image.jpg": "data:image/jpeg;base64,YWJj" },
};
const group = crypto.randomUUID();
const readerManager = {
  getBookmarks: async () => [item("2").bookmark],
  getThread: async () => story,
};
vi.mock("../session", () => ({
  useAuth: () => ({ instance: { capabilities: { x_threads: true } } }),
  useOffline: () => ({ manager: readerManager, initialized: true, online: true }),
}));

function item(id: string): ManifestItem {
  return {
    bookmark: {
      id,
      url: "https://x.com/oldname/status/" + id,
      normalized_url: "https://x.com/i/status/" + id,
      bucket: "reading",
      title: 'Name on X: "A full post" / X',
      title_source: "client",
      site_name: null,
      image_url: null,
      saved_via: "web",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
      extraction_status: null,
      share_url: null,
      x: {
        status: "ready",
        post_id: id,
        group_id: group,
        version: story.version,
        count: 2,
        article: false,
        words: 0,
        partial: false,
        name: "Name",
        handle: "test",
        title: "A full post",
        expires_at: Date.now() + 50000,
      },
    },
    article: null,
    narration: null,
  };
}
beforeEach(async () => {
  bindPrivateStorage("x-tests");
  await clearOfflineData();
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("downloads one offline copy with images for multiple saves, searches every anchor and clears on last delete", async () => {
  const items = [item("1"), item("2")];
  const client = {
    getSyncRevision: async () => ({ revision: 1 }),
    getManifest: async () => ({ revision: 1, items, next_cursor: null }),
    getXThread: vi.fn(async () => story),
  };
  const manager = new SyncManager(client as unknown as UrlKeepClient);
  await manager.syncOnce();
  await manager.waitForHydrationForTests();
  expect(client.getXThread).toHaveBeenCalledOnce();
  expect((await getBodyCoverage()).stored).toBe(1);
  expect(await manager.getThread("2")).toEqual(story);
  expect(await getOfflineReadableBookmarkIds()).toEqual(new Set(["1", "2"]));
  const all = await manager.getBookmarks();
  const rows = libraryRows(all, "");
  expect(rows).toHaveLength(1);
  expect(rows[0].saves).toHaveLength(2);
  expect(libraryRows(all, "@test")).toHaveLength(1);
  expect(libraryRows(all, "status/1")).toHaveLength(1);
  expect(shelf(rows[0])).toBe("x");
  expect(resolveBookmarkDestination(rows[0], false, true).kind).toBe("x");
  expect(resolveBookmarkDestination(rows[0], false, false).kind).toBe("unavailable");
  await replaceOfflineManifest([items[0]], 2);
  expect((await manager.getThread("1"))?.images).toEqual(story.images);
  await replaceOfflineManifest([], 3);
  expect(await (await getOfflineDb()).count("x_threads")).toBe(0);
});

it("rejects late versions, expired copies and downloads for a signed-out account", async () => {
  const data = item("1");
  await replaceOfflineManifest([data], 1);
  const generation = getPrivateStorageGeneration();
  expect(await putOfflineX("1", { ...story, version: crypto.randomUUID() }, generation)).toBe(false);
  expect(await putOfflineX("1", story, generation)).toBe(true);
  data.bookmark.x!.expires_at = 1;
  await replaceOfflineManifest([data], 2);
  expect(await (await getOfflineDb()).count("x_threads")).toBe(0);
  expect(await putOfflineX("1", story, generation)).toBe(false);
  await clearOfflineData();
  await replaceOfflineManifest([item("1")], 3);
  expect(await putOfflineX("1", story, generation)).toBe(false);
});

it("prefers an explicit shared URL over an X link in the text", () => {
  const text = "https://example.com/essay https://x.com/writer/article/123";
  expect(sharedUrl(new URLSearchParams({ text }))).toBe("https://x.com/writer/article/123");
  expect(sharedUrl(new URLSearchParams({ text, url: "https://example.com/" }))).toBe(
    "https://example.com/",
  );
});

it("renders native article blocks, byline, quote and offline photos as data, never HTML", async () => {
  const post = {
    ...story.posts[0],
    headline: "My Article",
    blocks: [
      { kind: "heading" as const, parts: [{ text: "First section" }] },
      { kind: "paragraph" as const, parts: [{ text: "<script>hi</script>", bold: true }] },
      { kind: "list" as const, parts: [{ text: "List item" }] },
      { kind: "code" as const, parts: [{ text: "some code" }] },
    ],
    media: [
      {
        url: Object.keys(story.images)[0],
        alt: "An offline image",
        video: false,
        width: 35,
        height: 20,
      },
    ],
    quote: story.posts[1],
  };
  render(
    <MemoryRouter>
      <ReadingPost post={post} size="m" index={0} count={2} images={story.images} online={false} />
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: "First section" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("My Article");
  expect(screen.getByRole("listitem")).toHaveTextContent("List item");
  expect(screen.getByText("<script>hi</script>").tagName).toBe("STRONG");
  expect(document.querySelector("script")).toBeNull();
  expect(screen.getByRole("img", { name: "An offline image" })).toHaveAttribute(
    "src",
    Object.values(story.images)[0],
  );
  const quote = screen.getByLabelText("Quoted post by @test");
  expect(quote).toBeVisible();
  expect(within(quote).queryByRole("button")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "An offline image" }));
  expect(screen.getByRole("dialog")).toBeVisible();
});

function renderReader() {
  render(
    <MemoryRouter initialEntries={["/x/2"]}>
      <Routes>
        <Route path="/x/:id" element={<XReader />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.findByRole("main");
}

it("opens a standalone post directly at the author even when it quotes another post", async () => {
  const { bookmark } = item("2");
  bookmark.x!.count = 1;
  vi.spyOn(readerManager, "getBookmarks").mockResolvedValue([bookmark]);
  vi.spyOn(readerManager, "getThread").mockResolvedValue({
    ...story,
    posts: [{ ...story.posts[1], parent: null, quote: story.posts[0] }],
  });
  const body = await renderReader();
  expect(body.firstElementChild).toHaveAttribute("id", "post-2");
  expect(screen.getByLabelText("Quoted post by @test")).toBeVisible();
  expect(screen.queryByText("1 post")).toBeNull();
  expect(screen.queryByText("available offline")).toBeNull();
});

it("keeps missing-post and refresh warnings above a single downloaded post", async () => {
  const { bookmark } = item("2");
  bookmark.x = { ...bookmark.x!, count: 1, partial: true, status: "error" };
  vi.spyOn(readerManager, "getBookmarks").mockResolvedValue([bookmark]);
  vi.spyOn(readerManager, "getThread").mockResolvedValue({
    ...story,
    posts: [story.posts[1]],
    earlier: true,
  });
  await renderReader();
  expect(screen.queryByText("Partial thread")).toBeNull();
  expect(screen.getByText("Earlier replies may be missing.")).toBeVisible();
  expect(screen.getByText(/Couldn’t update/)).toBeVisible();
  expect(screen.queryByText("1 post")).toBeNull();
});

it("keeps reading time and section navigation for a single X Article", async () => {
  const { bookmark } = item("2");
  bookmark.x = { ...bookmark.x!, count: 1, article: true, words: 450 };
  vi.spyOn(readerManager, "getBookmarks").mockResolvedValue([bookmark]);
  vi.spyOn(readerManager, "getThread").mockResolvedValue({
    ...story,
    posts: [{
      ...story.posts[1],
      parent: null,
      blocks: [
        { kind: "heading", parts: [{ text: "Introduction" }] },
        { kind: "heading", parts: [{ text: "Conclusion" }] },
      ],
    }],
  });
  await renderReader();
  expect(screen.getByText("Article · 2 min")).toBeVisible();
  expect(screen.getByRole("button", { name: "2 sections" })).toBeVisible();
});

it("starts at the first post with one position line and no save labels", async () => {
  const { bookmark } = item("2");
  bookmark.x!.post_id = "1";
  vi.spyOn(readerManager, "getBookmarks").mockResolvedValue([bookmark]);
  const body = await renderReader();
  const [first, second] = within(body).getAllByRole("article");
  expect(body.firstElementChild).toBe(first);
  expect(first).toHaveTextContent("Post 1 of 2");
  expect(second).toHaveTextContent("Post 2 of 2");
  expect(within(first).getByRole("img", { name: "Available offline" })).toBeVisible();
  expect(body).not.toHaveTextContent(/Saved here|Saved at|2 posts/i);
  expect(within(body).queryByLabelText("Saved post")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Jump to a post or section" }));
  const saved = within(screen.getByRole("dialog")).getByRole("img", { name: "Saved post" });
  expect(saved.closest("button")).toHaveTextContent("01");
});

it("marks multiple saves only in the outline and jumps to the chosen post", async () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(readerManager, "getBookmarks").mockResolvedValue([item("1").bookmark, item("2").bookmark]);
  const body = await renderReader();
  expect(body).not.toHaveTextContent(/Saved here|Saved at|2 saves/i);
  expect(within(body).queryByLabelText("Saved post")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Jump to a post or section" }));
  const marks = within(screen.getByRole("dialog")).getAllByRole("img", { name: "Saved post" });
  expect(marks).toHaveLength(2);
  fireEvent.click(marks[1]);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(body.lastElementChild).toHaveFocus());
});

it("lands below the sticky toolbar when the offline notice scrolls out of view", async () => {
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  await renderReader();
  const toolbar = screen.getByRole("banner");
  const target = screen.getAllByRole("article")[1];
  vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 61, 402, 55));
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 800, 402, 260));

  fireEvent.click(screen.getByRole("button", { name: "Jump to a post or section" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("img", { name: "Saved post" }));
  await waitFor(() => expect(scroll).toHaveBeenCalledWith(0, 800 - 55 - 14));
});

it("keeps reading time, partial status and download state together on the first post", async () => {
  const { bookmark } = item("2");
  bookmark.x = { ...bookmark.x!, partial: true, article: true, words: 450 };
  vi.spyOn(readerManager, "getBookmarks").mockResolvedValue([bookmark]);
  const body = await renderReader();
  const [first, second] = within(body).getAllByRole("article");
  expect(within(first).getByText("Article · 2 min")).toBeVisible();
  expect(within(first).getByText("partial")).toBeVisible();
  expect(within(first).getByRole("img", { name: "Available offline" })).toBeVisible();
  expect(second).not.toHaveTextContent(/Article|partial/);
  expect(within(second).queryByLabelText("Available offline")).toBeNull();
});

it("ends a thread at the last post and keeps saved-post mode in the jump menu", async () => {
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const body = await renderReader();
  expect(body.lastElementChild).toHaveAttribute("id", "post-2");
  expect(body.querySelector("footer")).toBeNull();
  expect(screen.getByRole("button", { name: "Check for more posts" })).toBeVisible();
  expect(screen.queryByText("Saved post only")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Jump to a post or section" }));
  fireEvent.click(screen.getByRole("button", { name: "Saved post only" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("article")).toHaveAttribute("id", "post-2");
  expect(body).toHaveTextContent("Post 2 of 2");
  expect(body).not.toHaveTextContent(/Saved|1 of 2/i);
  await waitFor(() => expect(scroll).toHaveBeenCalledWith(0, 0));
  fireEvent.click(screen.getByRole("button", { name: "Show thread" }));
  expect(screen.getAllByRole("article")).toHaveLength(2);
  await waitFor(() => expect(body.lastElementChild).toHaveFocus());
});

it("pairs the X mark with an outbound arrow and links each byline to its own original", () => {
  const post = { ...story.posts[0], quote: { ...story.posts[1], handle: "other" } };
  render(
    <MemoryRouter>
      <ReadingPost post={post} size="m" index={0} count={1} images={story.images} online />
    </MemoryRouter>,
  );
  const sources = screen.getAllByRole("link", { name: /View on X/ });
  expect(sources).toHaveLength(2);
  expect(sources[0]).toHaveAttribute("href", "https://x.com/test/status/1");
  expect(sources[1]).toHaveAttribute("href", "https://x.com/other/status/2");
  for (const source of sources) {
    expect(source).toHaveAttribute("target", "_blank");
    expect(source).not.toHaveTextContent("View on X");
    expect(source.querySelector("time")).toBeVisible();
    const mark = within(source).getByRole("img", { name: "View on X" });
    expect(mark.querySelectorAll("svg")).toHaveLength(2);
  }
});

it.each(["post", "article"])("uses an icon to expand and collapse a quoted %s offline", (kind) => {
  const quote = {
    ...story.posts[1],
    parts: [{ text: kind === "post" ? "A long quote. ".repeat(30) : "Preview" }],
    blocks: kind === "article" ? [{ kind: "paragraph" as const, parts: [{ text: "Full article" }] }] : [],
    media: [
      { url: Object.keys(story.images)[0], alt: "Quoted photo", video: false, width: 35, height: 20 },
    ],
  };
  const post = { ...story.posts[0], quote };
  render(
    <MemoryRouter>
      <ReadingPost post={post} size="m" index={0} count={1} images={story.images} online={false} />
    </MemoryRouter>,
  );
  const card = within(screen.getByLabelText("Quoted post by @test"));
  const button = card.getByRole("button", { name: "Expand quote", expanded: false });
  expect(button.textContent).toBe("");
  expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  expect(card.queryByRole("img", { name: "Quoted photo" })).toBeNull();
  expect(card.queryByText("Full article")).toBeNull();
  button.focus();
  fireEvent.click(button);
  expect(card.getByRole("button", { name: "Collapse quote", expanded: true })).toHaveFocus();
  expect(button.textContent).toBe("");
  expect(card.getByRole("img", { name: "Quoted photo" })).toBeVisible();
  if (kind === "article") expect(card.getByText("Full article")).toBeVisible();
  fireEvent.click(button);
  expect(card.getByRole("button", { name: "Expand quote", expanded: false })).toHaveFocus();
  expect(card.queryByRole("img", { name: "Quoted photo" })).toBeNull();
  expect(card.queryByText("Full article")).toBeNull();
});

it("keeps previously opened X reads downloaded through later versions outside the latest 20", async () => {
  const older = item("1");
  const generation = getPrivateStorageGeneration();
  await replaceOfflineManifest([older], 1);
  expect(await putOfflineX("1", story, generation)).toBe(true);

  const newest = Array.from({ length: 21 }, (_, i) => {
    const row = item(String(10 + i));
    row.bookmark.created_at = "2026-01-02";
    row.bookmark.x!.group_id = crypto.randomUUID();
    row.bookmark.x!.version = crypto.randomUUID();
    return row;
  });
  const changed = { ...story, version: crypto.randomUUID() };
  older.bookmark.x!.version = changed.version;
  await replaceOfflineManifest([...newest, older], 2);
  await replaceOfflineManifest([...newest, older], 3);
  expect(await (await getOfflineDb()).count("x_threads")).toBe(0);
  const { missing } = await getBodyCoverage(20);
  expect(missing).toHaveLength(21);
  expect(missing.at(-1)?.id).toBe(changed.version);
  expect(await putOfflineX("1", changed, generation)).toBe(true);
  expect((await getBodyCoverage(20)).missing).toHaveLength(20);
});
