import { it, expect, vi } from "vitest";
import {
  xAddress,
  xTitle,
  classifyBookmarkUrl,
  manifestResponseSchema,
  xThreadSchema,
  type XPost,
} from "@url-keep/shared";
import { testDatabase } from "../test-database";
import { hashToken, makeId, makeOpaqueToken } from "../utils";
import { api } from "../app";
import { saveBookmark } from "../save";
import { articleBlocks } from "./article";
import { normalizePost } from "./content";
import { chain, DAY, lookupThread, LookupFailure, RETENTION } from "./thread";
import { runOneX, joinWindows, maintainX } from "./worker";
import { xSummary, threadBody, queueX } from "./storage";

const post = (id: number, parent = id - 1, author = "123") => ({
  type: "status",
  provider: "twitter",
  id: String(id),
  text: "Heading " + id + "\n\nThis is a test post.",
  author: { id: author, name: "Reader", screen_name: "reader" },
  replying_to: parent ? { status: String(parent) } : null,
  created_timestamp: 1788888888,
});
const normalized = (id: number, parent?: number, author?: string) =>
  normalizePost(post(id, parent, author))!;
const fixture = (rows = [post(3), post(2), post(1)]) =>
  vi.fn(async (url: string | URL | Request) => {
    const id = String(url).split("/").pop();
    const status = rows.find((p) => p.id === id) ?? null;
    return Response.json({ code: status ? 200 : 404, status, thread: rows });
  });

function setup(automatic = true) {
  const store = testDatabase();
  const db = store.db;
  const user = "user-1";
  const save = (path: string, title?: string) => {
    const r = saveBookmark(
      store,
      user,
      { url: "https://x.com/" + path, saved_via: "web", title },
      automatic,
    );
    if (r instanceof Response) throw Error(String(r.status));
    return r.bookmark;
  };
  const process = (fetcher: typeof fetch = fixture()) =>
    runOneX({ DB: db, FETCH_PAGE: fetcher, X_THREADS: "true" });
  const summary = (id: string) => xSummary(db, store.getBookmarkById(user, id)!, true)!;
  const copy = (id: string) => xThreadSchema.parse(JSON.parse(threadBody(db, user, id)!.body));
  return { store, user, db, save, process, summary, copy };
}

it("recognizes exact X status and native article permalinks without treating profiles as posts", () => {
  for (const path of [
    "x.com/i/status/17",
    "mobile.twitter.com/i/web/status/17",
    "www.x.com/name/status/17/video/1?s=20",
    "fixupx.com/x/status/17/photo/3",
    "fxtwitter.com/x/status/17",
    "x.com/i/article/17",
    "x.com/author/article/17",
  ]) {
    expect(xAddress("https://" + path)?.id).toBe("17");
    expect(classifyBookmarkUrl("https://" + path).autoExtract).toBe(false);
  }
  for (const path of [
    "x.com/search?q=1",
    "x.com/i/spaces/123",
    "x.com.nice.test/x/status/17",
    "x.com/x/status/1oops",
    "x.com/reader/status/0",
    "me@x.com/name/status/17",
    "x.com:8443/i/status/17",
  ])
    expect(xAddress("https://" + path)).toBeNull();
  expect(xTitle('Name on X: "THE DAWN OF LIQUID SOFTWARE When writing code approaches zero')).toBe(
    "THE DAWN OF LIQUID SOFTWARE",
  );
  expect(xTitle("A short title | Some Person (@name) on X")).toBe("A short title");
  expect(xTitle("x.com", "reader")).toBe("Post by @reader");
});

it("orders unique direct replies and stops at forks, cycles, known gaps and other authors", () => {
  const variants: [XPost[], string, string[], string[]][] = [
    [
      [normalized(3), normalized(1), normalized(2), normalized(2), normalized(9, 2, "777")],
      "2",
      ["1", "2", "3"],
      [],
    ],
    [[normalized(1), normalized(2), normalized(3), normalized(4, 2)], "1", ["1", "2"], ["3", "4"]],
    [[normalized(1), normalized(2), normalized(3), normalized(4, 2)], "4", ["1", "2", "4"], ["3"]],
    [[normalized(1), normalized(2, 1, "222"), normalized(3), normalized(4)], "3", ["3", "4"], []],
    [[normalized(1, 3), normalized(2), normalized(3)], "2", ["2"], []],
    [[normalized(1), normalized(2), normalized(2, 1, "222"), normalized(3)], "3", ["3"], []],
  ];
  for (const [rows, anchor, expected, branches] of variants)
    for (const order of [rows, [...rows].reverse()]) {
      const result = chain(order, anchor);
      expect(result?.posts.map((x) => x.id)).toEqual(expected);
      expect(result?.branches).toEqual(branches);
    }
  expect(chain([normalized(1), normalized(3)], "3", new Set(["2"]))?.earlier).toBe(true);
  expect(chain([normalized(1), normalized(2)], "1", new Set(["1"]))).toBeNull();
});

it("recovers a long chain from the opening, middle and last URL in three requests or fewer", async () => {
  const all = Array.from({ length: 41 }, (_, i) => post(i + 1));
  for (const start of ["1", "16", "41"]) {
    const requests: string[] = [];
    const { thread } = await lookupThread(start, async (url, init) => {
      expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
      const id = String(url).split("/").pop()!;
      requests.push(id);
      const thread = id === "1" ? all.slice(0, 31) : id === "41" ? all.slice(5) : all;
      return Response.json({ code: 200, status: all[Number(id) - 1], thread });
    });
    expect(thread?.posts.map((p) => p.id)).toEqual(all.map((p) => p.id));
    expect(requests.length).toBeLessThanOrEqual(3);
    expect(thread?.earlier || thread?.later).toBe(false);
  }
});

it("preserves bad offsets, separates same-author quotes and removes only exact media tokens", () => {
  const original = "https://t.co/demo";
  const text = "😀 Body text and a photo " + original;
  const facet = { type: "media", original, indices: [text.indexOf(original), text.length] };
  const sample = {
    ...post(1),
    media: {
      photos: [{ type: "photo", url: "https://pbs.twimg.com/media/a.jpg", width: 2, height: 1 }],
    },
    quote: post(9),
    raw_text: { text, facets: [facet] },
  };
  expect(normalizePost(sample)?.parts[0].text).toBe("😀 Body text and a photo ");
  expect(normalizePost(sample)?.quote?.id).toBe("9");
  facet.indices = [0, original.length];
  expect(normalizePost(sample)?.parts[0].text).toBe(text);
  sample.media.photos[0].url = "https://unrelated.example/a";
  expect(normalizePost(sample)?.media).toEqual([]);
});

it("uses Unicode ranges, overlapping styles, embedded media and semantic blocks in native Articles", () => {
  const result = articleBlocks({
    content: {
      entityMap: [
        { key: "0", value: { type: "LINK", data: { url: "https://example.org/link" } } },
        { key: "1", value: { type: "MEDIA", data: { mediaItems: [{ mediaId: "9" }] } } },
        { key: "2", value: { type: "DIVIDER" } },
      ],
      blocks: [
        { type: "header-two", text: "Headline" },
        {
          type: "unstyled",
          text: "✨😀 hello",
          inlineStyleRanges: [
            { style: "Bold", offset: 3, length: 5 },
            { style: "Italic", offset: 4, length: 2 },
          ],
          entityRanges: [{ key: 0, offset: 3, length: 5 }],
        },
        { type: "ordered-list-item", text: "Item" },
        { type: "ordered-list-item", text: "Next" },
        { type: "blockquote", text: "Quote" },
        { type: "code-block", text: "print()" },
        { type: "atomic", entityRanges: [{ key: 1 }] },
        { type: "atomic", entityRanges: [{ key: 2 }] },
      ],
    },
    media_entities: [
      { media_id: "9", media_info: { original_img_url: "https://pbs.twimg.com/media/key.jpg" } },
    ],
  });
  expect(result.preview).toBe(false);
  expect(result.blocks.map((b) => b.kind)).toEqual([
    "heading",
    "paragraph",
    "number",
    "number",
    "quote",
    "code",
    "media",
    "divider",
  ]);
  expect(result.blocks[1].parts[2]).toEqual({
    text: "el",
    bold: true,
    italic: true,
    href: "https://example.org/link",
  });
  expect(result.blocks[3].number).toBe(2);
  expect(result.blocks[6].image?.url).toContain("key?format=jpg");
  expect(articleBlocks({ content: { blocks: [{ type: "atomic" }] } }).preview).toBe(true);
});

it("saves alternate URLs once and merges verified saves without double charging for the body", async () => {
  const { store, user, db, save, process, summary, copy } = setup();
  const first = save("old/status/2/photo/1?t=abc");
  expect(save("new/status/2").id).toBe(first.id);
  expect(summary(first.id).status).toBe("loading");
  expect(await process()).toBe(true);
  expect(copy(first.id).posts).toHaveLength(3);
  expect(summary(first.id).post_number).toBe(2);
  const group = summary(first.id).group_id;
  const other = save("i/web/status/3");
  expect(await process()).toBe(true);
  expect(summary(other.id)).toMatchObject({
    group_id: group,
    status: "ready",
    post_id: "3",
    post_number: 3,
    count: 3,
  });
  expect(db.all("SELECT id FROM x_threads")).toHaveLength(1);
  expect(db.get("SELECT stored_bytes FROM users")).toEqual({
    stored_bytes: Buffer.byteLength(threadBody(db, user, first.id)!.body),
  });
  store.rename(user, first.id, "My custom title", new Date().toISOString());
  save("new/status/2", "Changed metadata");
  expect(summary(first.id).title).toBe("My custom title");
  expect(threadBody(db, "someone-else", first.id)).toBeNull();
  store.deleteBookmark(user, first.id);
  expect(copy(other.id).posts).toHaveLength(3);
  store.deleteBookmark(user, other.id);
  expect(db.get("SELECT stored_bytes FROM users")).toEqual({ stored_bytes: 0 });
  expect(db.all("SELECT * FROM x_members")).toHaveLength(0);
});

it("links a raw article ID only after the publisher post proves it, retaining the article title and reading time", async () => {
  const { save, process, summary, copy, store, user } = setup();
  const draft = save("i/article/99");
  await process();
  expect(summary(draft.id).status).toBe("unavailable");
  const bookmark = save("writer/article/1");
  const status = {
    ...post(1),
    text: "https://t.co/stub",
    article: {
      id: "99",
      title: "Native title",
      content: { blocks: [{ type: "unstyled", text: "body text here" }] },
    },
  };
  await process(fixture([status]));
  expect(summary(bookmark.id)).toMatchObject({ article: true, words: 3, title: "Native title" });
  expect(copy(bookmark.id).posts[0].parts).toEqual([]);
  expect(summary(draft.id).group_id).toBe(summary(bookmark.id).group_id);
  expect(summary(draft.id).post_id).toBe("1");
  expect(save("writer/status/1").id).toBe(bookmark.id);
  store.deleteBookmark(user, bookmark.id);
  expect(save("writer/status/1").id).toBe(draft.id);
});

it("holds the best copy across a short response, limits retries, and purges when the server disables lookups or the copy expires", async () => {
  const { db, user, save, process, summary, copy } = setup();
  const item = save("i/status/1");
  await process();
  const before = copy(item.id);
  queueX(db, user, item.id);
  await process(fixture([post(1)]));
  expect(copy(item.id).posts).toHaveLength(3);
  expect(copy(item.id).checked_at).toBe(before.checked_at);
  expect(joinWindows(before, { ...before, posts: [normalized(1), normalized(7, 1)] })).toBeNull();
  queueX(db, user, item.id);
  await process(async () => new Response(null, { status: 429, headers: { "Retry-After": "600" } }));
  expect(db.get<{ next_at: number }>("SELECT next_at FROM x_saves")!.next_at).toBeGreaterThan(
    Date.now() + 590000,
  );
  expect(summary(item.id).count).toBe(3);
  maintainX(db, false);
  expect(summary(item.id)).toMatchObject({ version: null, status: "link" });
  expect(await process()).toBe(false);
  queueX(db, user, item.id);
  await process();
  db.run("UPDATE x_threads SET expires_at=expires_at-?", RETENTION + 1000);
  maintainX(db, true);
  expect(summary(item.id).version).toBeNull();
  expect(threadBody(db, user, item.id)).toBeNull();
});

it("never re-creates a deleted or cancelled save from a late response and respects the account limit", async () => {
  const { db, user, store, save, process, summary } = setup();
  const item = save("a/status/1");
  await process(async (url) => {
    store.deleteBookmark(user, item.id);
    return fixture()(url);
  });
  expect(db.all("SELECT * FROM x_threads")).toHaveLength(0);
  const other = save("a/status/2");
  await process(async (url) => {
    maintainX(db, false);
    return fixture()(url);
  });
  expect(summary(other.id).version).toBeNull();
  queueX(db, user, other.id);
  db.run("UPDATE users SET max_bytes=2");
  await process();
  expect(summary(other.id)).toMatchObject({ status: "quota", version: null });
});

it("refuses mismatched IDs, malformed payloads, and oversized replies without following redirects", async () => {
  for (const fetcher of [
    async () => Response.json({ code: 200, status: post(2), thread: [post(1)] }),
    async () => new Response("error"),
    async () => new Response("x".repeat(2 * 1024 * 1024 + 1)),
    async () => new Response(null, { status: 302, headers: { Location: "https://other.test/" } }),
  ])
    await expect(lookupThread("1", fetcher)).rejects.toBeInstanceOf(Error);
  await expect(lookupThread("../", fixture())).rejects.toBeInstanceOf(LookupFailure);
});

it("loads a saved link on demand after lookups are enabled, enforces versioned access, deletion and limited tokens", async () => {
  const { db, user, store, save, process } = setup(false);
  const app = api();
  const env = {
    DB: db,
    TOKEN_PEPPER: makeOpaqueToken(),
    PUBLIC_ORIGIN: "https://example.com",
    X_THREADS: "true",
  };
  const tokens = ["device", "save", "read"].map((kind) => {
    const token = makeOpaqueToken();
    db.run(
      "INSERT INTO access_tokens(id,user_id,token_hash,kind,name,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
      makeId(),
      user,
      hashToken(token, env.TOKEN_PEPPER),
      kind,
      "test",
      "2099-01-01",
      "2026-01-01",
    );
    return token;
  });
  const request = (path: string, method = "GET", body?: unknown, token = tokens[0]) =>
    app.request(
      env.PUBLIC_ORIGIN + "/api" + path,
      {
        method,
        headers: { Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      },
      env,
    );
  const link = save("i/status/1");
  const path = "/bookmarks/" + link.id + "/x";
  expect(await process()).toBe(false);
  expect((await request(path)).status).toBe(404);
  expect((await request(path + "/refresh", "POST")).status).toBe(202);
  const revision = store.getSyncRevision(user);
  await process();
  expect(store.getSyncRevision(user)).toBeGreaterThan(revision);
  const manifest = manifestResponseSchema.parse(await (await request("/sync/manifest")).json());
  expect(manifest.items[0].bookmark.x?.count).toBe(3);
  expect(manifest.items[0].article).toBeNull();
  expect((await request(path + "?version=wrong")).status).toBe(409);
  expect((await request(path, "GET", undefined, tokens[1])).status).toBe(403);
  expect((await request(path, "GET", undefined, tokens[2])).status).toBe(200);
  expect((await request(path + "/refresh", "POST", undefined, tokens[2])).status).toBe(403);
  expect((await request(path + "/refresh", "POST")).status).toBe(202);
  await process(async () =>
    Response.json({
      code: 200,
      status: { provider: "twitter", type: "tombstone", id: "1", reason: "deleted" },
    }),
  );
  expect((await request(path)).status).toBe(404);
});

it("drops a withdrawn quote from the same response and from previously saved copies", async () => {
  const { db, user, save, process, summary, copy } = setup();
  const quoted = post(4, 0, "111");
  const original = { ...post(1), quote: quoted };
  const saveOne = save("reader/status/1");
  await process(async () => Response.json({ code: 200, status: original, thread: [] }));
  expect(copy(saveOne.id).posts[0].quote?.id).toBe("4");
  const tombstone = { provider: "twitter", type: "tombstone", id: "4", reason: "deleted" };
  const saveTwo = save("reader/status/6");
  const focal = { ...post(6, 0), quote: tombstone };
  await process(async () => Response.json({ code: 200, status: focal, thread: [] }));
  expect(summary(saveOne.id).version).toBeNull();
  expect(copy(saveTwo.id).posts[0].quote_missing).toBe(true);
  queueX(db, user, saveOne.id);
  await process(async () => Response.json({ code: 200, status: original, thread: [tombstone] }));
  expect(copy(saveOne.id).posts[0].quote).toBeUndefined();
  expect(copy(saveOne.id).posts[0].quote_missing).toBe(true);
});

it("rechecks a saved thread the next day after exhausting the short retry budget", async () => {
  const { db, user, save, process, summary } = setup();
  const saved = save("a/status/1");
  await process();
  const now = Date.now();
  const expires = summary(saved.id).expires_at;
  db.run(
    "INSERT INTO access_tokens(id,user_id,token_hash,kind,name,expires_at,created_at,last_used_at) VALUES(?,?,?,?,?,?,?,?)",
    makeId(), user, makeOpaqueToken(), "device", "test", "2099-01-01", "2026-01-01", new Date(now).toISOString(),
  );
  db.run("UPDATE x_threads SET last_attempt=0");
  maintainX(db, true);
  expect(summary(saved.id).status).toBe("loading");
  for (let attempt = 0; attempt < 3; attempt++) {
    db.run("UPDATE x_saves SET next_at=0 WHERE next_at IS NOT NULL");
    expect(await process(async () => new Response(null, { status: 503 }))).toBe(true);
  }
  expect(summary(saved.id).version).not.toBeNull();
  expect(summary(saved.id).expires_at).toBe(expires);
  maintainX(db, true);
  expect(summary(saved.id).status).toBe("error");
  expect(await process()).toBe(false);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(now + DAY + 1000);
    db.run("UPDATE access_tokens SET last_used_at=?", new Date().toISOString());
    maintainX(db, true);
    expect(await process()).toBe(true);
    expect(summary(saved.id).status).toBe("ready");
  } finally {
    vi.useRealTimers();
  }
});
