import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  captureResponseSchema,
  syncRevisionResponseSchema,
  type BookmarkMutationResponse,
  type ManifestResponse,
} from "@url-keep/shared";
import { runOneExtraction } from "./jobs";
import { newToken } from "./accounts";
import { createApp } from "./app";
import { testDatabase } from "./test-database";
import { hashPassword, makeId, nowIso } from "./utils";
import type { BookmarkRecord, UserRecord } from "./types";

const TEST_ENV = {
  TOKEN_PEPPER: "p".repeat(32),
  PUBLIC_ORIGIN: "http://localhost:5173",
  PUBLIC_SHARING: "true",
};

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("api", () => {
  let store: ReturnType<typeof testDatabase>;
  let app: ReturnType<typeof createApp>;
  let user: UserRecord;
  let passwordHash: string;

  async function processNextArticle(text = "offline article text ") {
    const result = await runOneExtraction({
      DB: store.db,
      FETCH_PAGE: async () =>
        new Response(
          `<html><head><title>example.com</title></head><body><article><p>${text.repeat(28)}</p></article></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        ),
    });
    expect(result).toBe(true);
  }

  async function request(input: string | Request, init?: RequestInit, env: typeof TEST_ENV = TEST_ENV) {
    return app.request(input, init, { ...env, DB: store.db });
  }

  async function web() {
    const res = await request("http://localhost/auth/session", {
      method: "POST",
      headers: { Origin: TEST_ENV.PUBLIC_ORIGIN, "X-URL-Keep": "1" },
      body: JSON.stringify({ email: user.email, password: "secret", client_name: "browser" }),
    });
    return {
      Cookie: res.headers.get("Set-Cookie")!.split(";")[0],
      Origin: TEST_ENV.PUBLIC_ORIGIN,
      "X-URL-Keep": "1",
    };
  }

  beforeAll(async () => {
    passwordHash = await hashPassword("secret");
  });

  beforeEach(() => {
    store = testDatabase(false);
    app = createApp();
    user = {
      id: "user-1",
      email: "me@example.com",
      passwordHash,
      createdAt: nowIso(),
    };
    store.accounts.insertUser(user);
  });

  function deviceToken() {
    const { record, token } = newToken(user, "web app", "device", TEST_ENV.TOKEN_PEPPER);
    expect(store.accounts.insertAccessToken(record, user.passwordHash)).toBe(true);
    return token;
  }

  async function login(clientName = "web app") {
    const response = await request("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: user.email,
        password: "secret",
        client_name: clientName,
      }),
    });
    expect(response.status).toBe(200);
    return json<{ token: string }>(response);
  }

  async function createBookmark(
    token: string,
    url: string,
    options: Partial<{
      image_url: string;
      title: string;
      saved_via: "web" | "extension" | "mobile_web" | "ios_share";
    }> = {},
  ) {
    const response = await request("http://localhost/bookmarks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url,
        saved_via: options.saved_via ?? "web",
        ...(options.image_url ? { image_url: options.image_url } : {}),
        ...(options.title ? { title: options.title } : {}),
      }),
    });
    expect(response.status).toBe(201);
    return json<BookmarkMutationResponse>(response);
  }

  async function extractBookmark(token: string, bookmarkId: string, force = false) {
    const suffix = force ? "?force=true" : "";
    return request(`http://localhost/bookmarks/${bookmarkId}/extract${suffix}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  it("coalesces simultaneous phone and browser saves without invalidating sync on repeat", async () => {
    const token = deviceToken();
    const save = (source: string) =>
      request("http://localhost/bookmarks", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://example.com/race", saved_via: source }),
      });
    const results = await Promise.all([save("ios_share"), save("extension")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    const [first, second] = await Promise.all(results.map((r) => json<BookmarkMutationResponse>(r)));
    expect(first.item.bookmark.id).toBe(second.item.bookmark.id);
    const revision = store.getSyncRevision(user.id);
    expect((await save("ios_share")).status).toBe(200);
    expect(store.getSyncRevision(user.id)).toBe(revision);
  });

  it("authenticates, exposes the current session, and rejects bad credentials", async () => {
    const { token } = await login();
    expect(token.startsWith("uk_")).toBe(true);

    const me = await request("http://localhost/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(200);
    expect((await json<{ user: { email: string } }>(me)).user.email).toBe(user.email);

    const failure = await request("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: user.email,
        password: "wrong",
        client_name: "web app",
      }),
    });
    expect(failure.status).toBe(401);
  });

  it("keeps the session valid when a password confirmation is wrong", async () => {
    const { token } = await login();
    const session = await web();
    const change = await request("http://localhost/auth/password", {
      method: "PATCH",
      headers: { ...session, "Content-Type": "application/json" },
      body: JSON.stringify({ current_password: "wrong", new_password: "a longer new secret" }),
    });
    expect(change.status).toBe(400);
    expect(await json(change)).toMatchObject({ error: { code: "incorrect_password" } });
    expect((await request("http://localhost/auth/me", { headers: session })).status).toBe(200);
    expect(
      (await request("http://localhost/auth/me", { headers: { Authorization: "Bearer " + token } }))
        .status,
    ).toBe(200);
  });

  it("does not allow a different browser origin to read the API", async () => {
    const response = await request("http://localhost/instance", {
      headers: { Origin: "https://other.example" },
    });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("creates metadata only and returns authoritative mutation patches", async () => {
    const token = deviceToken();
    const created = await createBookmark(token, "https://example.com/post");

    expect(created.item.bookmark).toMatchObject({
      url: "https://example.com/post",
      title: "example.com",
      title_source: "fallback",
      bucket: "reading",
      extraction_status: "pending",
    });
    expect(created.item.article).toBeNull();
    expect(store.db.all("SELECT * FROM extraction_jobs")).toHaveLength(1);

    const duplicateResponse = await request("http://localhost/bookmarks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: "https://example.com/post",
        title: "Real title",
        saved_via: "extension",
      }),
    });
    expect(duplicateResponse.status).toBe(200);
    const duplicate = await json<BookmarkMutationResponse>(duplicateResponse);
    expect(duplicate.item.bookmark.title).toBe("Real title");
    expect(duplicate.item.bookmark.title_source).toBe("client");
    expect(duplicate.item.bookmark.saved_via).toBe("web");
  });

  it("preserves user titles and canonicalizes special bookmark URLs", async () => {
    const token = deviceToken();
    const created = await createBookmark(token, "https://example.com/title", {
      title: "Client title",
      saved_via: "extension",
    });
    const id = created.item.bookmark.id;
    const edit = await request(`http://localhost/bookmarks/${id}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "My title" }),
    });
    expect((await json<BookmarkMutationResponse>(edit)).item.bookmark.title_source).toBe("user");

    const duplicate = await request("http://localhost/bookmarks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: "https://example.com/title",
        title: "Remote title",
        saved_via: "extension",
      }),
    });
    expect((await json<BookmarkMutationResponse>(duplicate)).item.bookmark.title).toBe("My title");

    const hackmd = await createBookmark(token, "https://hackmd.io/@murderteeth/S1A4kz-9bg.md?no-meta", {
      title: "raw URL",
      saved_via: "extension",
    });
    expect(hackmd.item.bookmark.url).toBe("https://hackmd.io/@murderteeth/S1A4kz-9bg");
    expect(hackmd.item.bookmark.title).toBe("hackmd.io");

    const video = await createBookmark(token, "https://youtu.be/abc123");
    expect(video).toMatchObject({ outcome: "link_saved" });
    expect(video.item.bookmark.bucket).toBe("videos");
    expect(video.item.bookmark.extraction_status).toBeNull();
  });

  it("syncs video checkpoints separately and rejects a stale rewind", async () => {
    const session = await web();
    const token = deviceToken();
    const item = await createBookmark(token, "https://youtu.be/AbCdEfGh123");
    const id = item.item.bookmark.id;
    const revision = store.getSyncRevision(user.id);
    const save = (sequence: number, position: number, watched = false) =>
      request("http://localhost/bookmarks/" + id + "/progress", {
        method: "PUT", headers: session,
        body: JSON.stringify({ sequence, position, duration: 100, watched }),
      }).then(r => r.json());
    const first = await save(0, 55);
    expect(first.applied).toBe(true);
    const second = await save(first.state.sequence, 10);
    expect(second.applied).toBe(true);
    expect(await save(first.state.sequence, 65)).toEqual({applied:false,state:second.state});
    const done = await save(second.state.sequence, 100, true);
    expect(done.state).toMatchObject({position:0,watched:true});
    expect(store.getSyncRevision(user.id)).toBe(revision);
    const changes = await request("http://localhost/videos/progress?after="+first.state.sequence, {headers:session});
    expect(await changes.json()).toEqual({items:[done.state]});
    store.deleteBookmark(user.id,id);
    expect(store.db.all("SELECT * FROM watch_state")).toEqual([]);
  });

  it("accepts bounded raw capture and exposes body only by immutable article id", async () => {
    const token = deviceToken();
    const created = await createBookmark(token, "https://example.com/live/article", {
      saved_via: "ios_share",
    });
    expect(created).toMatchObject({
      outcome: "queued",
      item: { bookmark: { saved_via: "ios_share" } },
    });
    const id = created.item.bookmark.id;
    const capture = await request(`http://localhost/bookmarks/${id}/capture`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/html; charset=utf-8",
      },
      body: `
        <html><head>
          <title>Captured title</title>
          <meta property="og:image" content="/captured-lead.jpg">
        </head><body><article>
          <h1>Captured title</h1>
          <p>${"Private client-rendered article content remains available offline. ".repeat(8)}</p>
          <a href="/relative" onclick="steal()">relative link</a>
          <script>steal()</script><iframe src="https://evil.example"></iframe>
        </article></body></html>
      `,
    });
    expect(capture.status).toBe(200);
    const mutation = await json<BookmarkMutationResponse>(capture);
    expect(mutation.item.bookmark.title).toBe("Captured title");
    expect(mutation.item.bookmark.title_source).toBe("client");
    expect(mutation.item.bookmark.image_url).toBe("https://example.com/captured-lead.jpg");
    expect(mutation.item.article).toMatchObject({ status: "complete", content_source: "client" });
    expect(mutation.item.article).not.toHaveProperty("content_html");

    const body = await request(`http://localhost/articles/${mutation.item.article!.id}/body`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(body.status).toBe(200);
    expect(body.headers.get("Content-Type")).toContain("text/html");
    expect(body.headers.get("Cache-Control")).toBe("private, no-store");
    expect(body.headers.get("ETag")).toBe(`"${mutation.item.article!.id}"`);
    const html = await body.text();
    expect(html).toContain('href="https://example.com/relative"');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<iframe");

    expect(
      (
        await request(`http://localhost/bookmarks/${id}/content`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(404);
  });

  it("keeps a full subscriber article, its public link and audio until the reviewed teaser is approved", async () => {
    const token = deviceToken();
    const id = (
      await createBookmark(token, "https://example.com/subscriber", { saved_via: "ios_share" })
    ).item.bookmark.id;
    const upload = async (body: string, base?: string, approval?: string, review = false) => {
      const response = await request(`http://localhost/bookmarks/${id}/capture` + (review ? "?review=1" : ""), {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "text/html",
          ...(base && { "X-URL-Keep-Base": base }),
          ...(approval && { "X-URL-Keep-Replace": approval }),
        },
        body: `<article><p>${body}</p></article>`,
      });
      return captureResponseSchema.parse(await response.json());
    };
    const full = "Members can read the whole private story. ".repeat(60);
    const teaser = "Read the introduction and subscribe for full access. ".repeat(6);
    expect((await upload("Too short")).outcome).toBe("failed_pending");
    expect(store.db.get("SELECT 1 FROM extraction_jobs WHERE bookmark_id=?", id)).toBeTruthy();
    expect((await upload(full, undefined, undefined, true)).outcome).toBe("stale");
    const saved = await upload(full);
    expect(saved.outcome).toBe("captured");
    const base = saved.item.article!.id;
    store.enableBookmarkShare(user.id, id, base, "public", nowIso());
    store.db.run(
      `INSERT INTO narrations(id,article_id,service_job_id,text_sha256,status,created_at,updated_at)
      VALUES('audio',?,'job',?,'pending','now','now')`,
      base,
      "0".repeat(64),
    );
    expect((await upload(full, base)).outcome).toBe("unchanged");
    expect((await upload("logged out", base)).outcome).toBe("failed_preserved");
    // Opening an outbox conflict must never write, even for a longer page.
    const queued = await upload(full + full, undefined, undefined, true);
    if (queued.outcome !== "review") throw Error(queued.outcome);
    expect(queued.item.article!.id).toBe(base);
    expect(queued.review.text).toContain("Members");
    expect((await upload(full + full, base, queued.review.approval, true)).outcome).toBe("review");
    const shorter = await upload(teaser, base);
    if (shorter.outcome !== "review") throw Error(shorter.outcome);
    expect(shorter.review.text).toContain("subscribe");
    const proof = shorter.review.approval;
    expect((await upload(teaser + "changed", base, proof)).outcome).toBe("stale");
    expect((await upload(full + full, base, proof)).outcome).toBe("stale");
    expect(store.getArticleContentByBookmarkId(user.id, id)?.id).toBe(base);
    expect(store.getBookmarkShare(user.id, id)?.shareId).toBe("public");
    expect(store.db.get("SELECT 1 FROM narrations")).toBeTruthy();
    const replacement = await upload(teaser, base, proof);
    expect(replacement.outcome).toBe("captured");
    expect(store.getBookmarkShare(user.id, id)).toBeNull();
    expect(store.db.get("SELECT 1 FROM narrations")).toBeFalsy();
    expect(store.db.get("SELECT 1 FROM narration_cleanup_jobs")).toBeTruthy();
    const improved = await upload(full, replacement.item.article!.id);
    expect(improved.outcome).toBe("captured");
    const latest = improved.item.article!.id;
    store.enableBookmarkShare(user.id, id, latest, "new-link", nowIso());
    expect((await upload(full + full, base, queued.review.approval)).outcome).toBe("stale");
    expect(store.getBookmarkShare(user.id, id)?.shareId).toBe("new-link");
    // A retry of the save that already landed is not a conflict. An older page is.
    expect((await upload(full)).outcome).toBe("unchanged");
    expect((await upload(full, base)).outcome).toBe("unchanged");
    expect((await upload(full + "Older")).outcome).toBe("stale");
    expect(store.getArticleContentByBookmarkId(user.id, id)?.id).toBe(improved.item.article!.id);
    expect((await upload(teaser, base, proof)).outcome).toBe("stale");
    expect((await upload(teaser, improved.item.article!.id, proof)).outcome).toBe("stale");
    const concurrent = await Promise.all(
      ["One", "Two"].map((x) => upload(full + x, improved.item.article!.id)),
    );
    expect(concurrent.map((x) => x.outcome).sort()).toEqual(["captured", "stale"]);
    expect((await upload(full)).outcome).toBe("stale");
  });

  it("enforces raw capture content type and streamed byte limits", async () => {
    const token = deviceToken();
    const created = await createBookmark(token, "https://example.com/limits");
    const id = created.item.bookmark.id;

    const wrongType = await request(`http://localhost/bookmarks/${id}/capture`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(wrongType.status).toBe(415);

    const bytes = new TextEncoder().encode("x".repeat(5 * 1024 * 1024 + 1));
    const oversized = await request(
      new Request(`http://localhost/bookmarks/${id}/capture`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "text/html",
          "Content-Length": "1",
        },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        duplex: "half",
      } as RequestInit & { duplex: "half" }),
    );
    expect(oversized.status).toBe(413);
    expect((await json<{ error: { code: string } }>(oversized)).error.code).toBe("payload_too_large");
  });

  it("coalesces manual retries with queued work and protects complete client copies", async () => {
    const token = deviceToken();
    const created = await createBookmark(token, "https://example.com/extract");
    const id = created.item.bookmark.id;
    const first = await extractBookmark(token, id);
    expect(first.status).toBe(202);
    expect((await json<BookmarkMutationResponse>(first)).item.bookmark.extraction_status).toBe(
      "pending",
    );
    expect(store.db.all("SELECT * FROM extraction_jobs")).toHaveLength(1);
    await processNextArticle();
    const done = await extractBookmark(token, id);
    expect(done.status).toBe(200);
    expect((await json<BookmarkMutationResponse>(done)).item.article?.status).toBe("complete");
    expect(store.db.all("SELECT * FROM extraction_jobs")).toHaveLength(0);
    const original = store.getArticleContentByBookmarkId(user.id, id);
    expect((await extractBookmark(token, id, true)).status).toBe(202);
    await processNextArticle();
    expect(store.getArticleContentByBookmarkId(user.id, id)?.id).toBe(original?.id);
    await extractBookmark(token, id, true);
    await runOneExtraction({
      DB: store.db,
      FETCH_PAGE: async () =>
        new Response("<article><p>" + "Subscribe. ".repeat(12) + "</p></article>", {
          headers: { "Content-Type": "text/html" },
        }),
    });
    expect(store.getArticleContentByBookmarkId(user.id, id)?.id).toBe(original?.id);

    const client = await createBookmark(token, "https://example.com/client");
    const clientId = client.item.bookmark.id;
    await request(`http://localhost/bookmarks/${clientId}/capture`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/html" },
      body: `<article><p>${"client content remains authoritative ".repeat(8)}</p></article>`,
    });
    const forceClient = await extractBookmark(token, clientId, true);
    expect(forceClient.status).toBe(409);
    expect((await json<{ error: { code: string } }>(forceClient)).error.code).toBe(
      "client_content_exists",
    );

    const social = await createBookmark(token, "https://x.com/example/status/12345");
    const unavailable = await extractBookmark(token, social.item.bookmark.id);
    expect(unavailable.status).toBe(409);
    expect((await json<{ error: { code: string } }>(unavailable)).error.code).toBe(
      "extraction_unavailable",
    );
  });

  it("conditionally replays edits without overwriting a newer title or deleting a replacement copy", async () => {
    const token = deviceToken();
    const { item } = await createBookmark(token, "https://example.com/started-offline");
    const id = item.bookmark.id;
    const address = "http://localhost/bookmarks/" + id;
    const headers = {
      Authorization: "Bearer " + token, "Content-Type": "application/json",
      "X-URL-Keep-Updated": item.bookmark.updated_at,
    };
    const rename = (title: string) => request(address, {
      method: "PATCH", headers, body: JSON.stringify({ title }),
    });
    const renamed = await json<BookmarkMutationResponse>(await rename("Newer title"));
    expect(renamed.item.bookmark.updated_at).not.toBe(headers["X-URL-Keep-Updated"]);
    expect((await rename("Stale title")).status).toBe(409);
    expect(store.getBookmarkById(user.id, id)?.title).toBe("Newer title");
    expect((await request(address, { method: "DELETE", headers })).status).toBe(409);
    await processNextArticle();
    const current = store.getBookmarkById(user.id, id)!;
    const article = store.getArticleContentByBookmarkId(user.id, id)!;
    const remove = (base: string) => request(address, {
      method: "DELETE",
      headers: { ...headers, "X-URL-Keep-Updated": current.updatedAt, "X-URL-Keep-Base": base },
    });
    const conflict = await remove("none");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "bookmark_changed" } });
    expect((await remove(makeId())).status).toBe(409);
    expect((await remove(article.id)).status).toBe(204);
    expect((await remove(article.id)).status).toBe(404);
  });

  it("returns the same current saves as a full list after concurrent changes, without unchanged rows", async () => {
    const token = deviceToken();
    const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const revision = async (since: number) => {
      const response = await request("http://localhost/sync/revision?since=" + since, { headers });
      return syncRevisionResponseSchema.parse(await response.json());
    };
    const saved = await createBookmark(token, "https://example.com/first");
    await processNextArticle();
    const removed = await createBookmark(token, "https://example.com/remove");
    const waiting = await createBookmark(token, "https://example.com/waiting");
    const start = store.getSyncRevision(user.id);
    expect(await revision(start)).toEqual({ revision: start });
    const address = (id: string) => "http://localhost/bookmarks/" + id;
    await request(address(removed.item.bookmark.id), { method: "DELETE", headers });
    const added = await createBookmark(token, "https://example.com/added");
    await processNextArticle();
    for (const title of ["New name", "Final name"]) {
      const response = await request(address(added.item.bookmark.id), {
        method: "PATCH", headers, body: JSON.stringify({ title }),
      });
      expect(response.ok).toBe(true);
    }
    const result = await revision(start);
    const full = await json<ManifestResponse>(await request("http://localhost/sync/manifest", { headers }));
    expect(result.changes?.items).toEqual(full.items.filter(row => row.bookmark.id !== saved.item.bookmark.id));
    expect(result.changes?.items.map(item => item.bookmark.id).sort())
      .toEqual([added.item.bookmark.id, waiting.item.bookmark.id].sort());
    expect(result.changes?.removed).toEqual([removed.item.bookmark.id]);
    expect(result.changes?.since).toBe(start);
    expect(result.revision).toBe(store.getSyncRevision(user.id));
    expect(await revision(result.revision)).toEqual({ revision: result.revision });
    // No partial result if even one revision in the requested range is unknown.
    store.db.run("UPDATE offline_sync_state SET revision = revision + 1 WHERE user_id = ?", user.id);
    expect(await revision(start)).toEqual({ revision: result.revision + 1 });
  });

  it("bounds change history and isolates equal revisions on different accounts", async () => {
    const token = deviceToken();
    const { item } = await createBookmark(token, "https://example.com/bounded");
    const first = store.getSyncRevision(user.id);
    store.db.transaction(() => {
      for (let n = 0; n < 520; n++)
        store.db.run("UPDATE bookmarks SET title = ? WHERE id = ?", "Title " + n, item.bookmark.id);
    });
    const last = store.getSyncRevision(user.id);
    expect(last - first).toBe(520);
    expect(store.db.get("SELECT count(*) AS n FROM offline_changes WHERE user_id=?", user.id)).toMatchObject({ n: 512 });
    expect(store.manifestChanges(user.id, first, last, 100)).toBeUndefined();
    expect(store.manifestChanges(user.id, last - 512, last, 100)?.items).toHaveLength(1);
    expect(store.manifestChanges("another user", last - 1, last, 100)).toBeUndefined();
    const original = store.getSyncRevision(user.id);
    const other = makeId();
    store.accounts.insertUser({ ...user, id: other, email: "different@example.com" });
    store.db.run("INSERT INTO offline_sync_state VALUES (?,?)", other, original);
    store.db.run("INSERT INTO offline_changes VALUES (?,?,?)", other, original, makeId());
    const change = store.manifestChanges(other, original - 1, original, 1);
    expect(change?.items).toEqual([]);
    expect(change?.removed).toHaveLength(1);
    store.db.run("DELETE FROM users WHERE id=?", other);
    expect(store.db.get("SELECT 1 FROM offline_changes WHERE user_id=?", other)).toBeNull();
  });

  it("keeps the first page small and batches later pages without losing timestamp ties", async () => {
    const token = deviceToken();
    const headers = { Authorization: "Bearer " + token };
    const ids = Array.from({ length: 605 }, () => makeId()).sort().reverse();
    const time = nowIso();
    store.db.transaction(() => {
      for (const id of ids) {
        const url = "https://example.com/" + id;
        store.db.run(
          "INSERT INTO bookmarks(id,user_id,url,normalized_url,bucket,title,title_source,created_at,updated_at,saved_via) VALUES(?,?,?,?,'reading','Story','user',?,?,'web')",
          id, user.id, url, url, time, time,
        );
      }
    });
    const page = async (cursor: string | null, batch = true) => {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", cursor);
      if (batch) params.set("batch", "1");
      return json<ManifestResponse>(await request("http://localhost/sync/manifest?" + params, { headers }));
    };
    const first = await page(null);
    expect(first.revision).toBe(store.getSyncRevision(user.id));
    expect(first.items).toHaveLength(100);
    expect((await page(first.next_cursor, false)).items).toHaveLength(100);
    const next = await page(first.next_cursor);
    expect(next.items).toHaveLength(500);
    const last = await page(next.next_cursor);
    expect(last.next_cursor).toBeNull();
    expect([...first.items, ...next.items, ...last.items].map(row => row.bookmark.id)).toEqual(ids);
  });

  it("serves a paginated metadata manifest with a separate monotonic revision", async () => {
    const token = deviceToken();
    const initialRevision = await request("http://localhost/sync/revision", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await json(initialRevision)).toEqual({ revision: 0 });
    expect(initialRevision.headers.get("Cache-Control")).toBe("no-store");

    await createBookmark(token, "https://example.com/one");
    await createBookmark(token, "https://example.com/two");
    await createBookmark(token, "https://example.com/three");
    await processNextArticle();

    const pageOneResponse = await request("http://localhost/sync/manifest?limit=2", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const pageOne = await json<ManifestResponse>(pageOneResponse);
    expect(pageOne.items).toHaveLength(2);
    expect(pageOne.next_cursor).not.toBeNull();
    expect(pageOne.items.every((item) => !Object.hasOwn(item.article ?? {}, "content_html"))).toBe(
      true,
    );

    const pageTwo = await json<ManifestResponse>(
      await request(
        `http://localhost/sync/manifest?limit=2&cursor=${encodeURIComponent(pageOne.next_cursor!)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    );
    expect(pageTwo.items).toHaveLength(1);
    expect(pageTwo.next_cursor).toBeNull();

    const revision = await json<{ revision: number }>(
      await request("http://localhost/sync/revision", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(revision.revision).toBeGreaterThan(0);
    expect(
      (
        await request("http://localhost/sync/manifest?cursor=invalid", {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("http://localhost/sync/manifest?limit=101", {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(400);
  });

  it("removes the legacy list, status, bundle, and JSON body read routes", async () => {
    const token = deviceToken();
    const headers = { Authorization: `Bearer ${token}` };
    expect((await request("http://localhost/bookmarks", { headers })).status).toBe(404);
    expect((await request("http://localhost/offline/status", { headers })).status).toBe(404);
    expect((await request("http://localhost/offline/bundle", { headers })).status).toBe(404);
    expect((await request("http://localhost/bookmarks/unknown/content", { headers })).status).toBe(404);
  });

  it("publishes metadata and HTML separately, idempotently, and revokes on replacement", async () => {
    const token = deviceToken();
    const created = await createBookmark(token, "https://example.com/shareable", {
      image_url: "https://cdn.example.com/shareable.jpg",
    });
    const id = created.item.bookmark.id;
    await processNextArticle();
    const revisionBeforeShare = (
      await json<{ revision: number }>(
        await request("http://localhost/sync/revision", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
    ).revision;

    const articleId = store.getArticleContentByBookmarkId(user.id, id)!.id;
    const publish = (article_id: string) =>
      request(`http://localhost/bookmarks/${id}/share`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ article_id }),
      });
    expect((await publish(makeId())).status).toBe(409);
    const enabledResponse = await publish(articleId);
    expect(enabledResponse.status).toBe(200);
    const enabled = await json<{ item: { share_url: string } }>(enabledResponse);
    const tokenPart = enabled.item.share_url.split("/s/")[1];
    const second = await json<typeof enabled>(await publish(articleId));
    expect(second.item.share_url).toBe(enabled.item.share_url);
    const revisionAfterShare = (
      await json<{ revision: number }>(
        await request("http://localhost/sync/revision", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
    ).revision;
    expect(revisionAfterShare).toBeGreaterThan(revisionBeforeShare);

    const metadataResponse = await request(`http://localhost/public/shares/${tokenPart}`);
    const metadata = await json<{
      item: {
        article_id: string;
        title: string;
        url: string;
        image_url: string | null;
        content_html?: string;
      };
    }>(metadataResponse);
    expect(metadata.item).toMatchObject({
      title: "example.com",
      url: "https://example.com/shareable",
      image_url: "https://cdn.example.com/shareable.jpg",
    });
    expect(metadata.item.content_html).toBeUndefined();
    expect(metadataResponse.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    const bodyResponse = await request(`http://localhost/public/shares/${tokenPart}/body`);
    expect(bodyResponse.status).toBe(200);
    expect(await bodyResponse.text()).toContain("offline article text");
    expect(bodyResponse.headers.get("ETag")).toBe(`"${metadata.item.article_id}"`);

    const revisionAfterRead = (
      await json<{ revision: number }>(
        await request("http://localhost/sync/revision", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
    ).revision;
    expect(revisionAfterRead).toBe(revisionAfterShare);

    await extractBookmark(token, id, true);
    await processNextArticle();
    expect((await request(`http://localhost/public/shares/${tokenPart}`)).status).toBe(200);
    await extractBookmark(token, id, true);
    await processNextArticle("The expanded and updated article. ");
    expect((await publish(articleId)).status).toBe(409);
    expect((await request(`http://localhost/public/shares/${tokenPart}`)).status).toBe(404);
    expect(
      (
        await json<{ item: { enabled: boolean } }>(
          await request(`http://localhost/bookmarks/${id}/share`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
        )
      ).item.enabled,
    ).toBe(false);
  });

  it("labels a paywall teaser as a possible preview, lets it be published and never lets one quietly replace a full copy", async () => {
    const token = deviceToken();
    const headers = { Authorization: `Bearer ${token}` };
    const id = (await createBookmark(token, "https://example.com/paid")).item.bookmark.id;
    const capture = (text: string, base?: string, upgrade = false) =>
      request(`http://localhost/bookmarks/${id}/capture${upgrade ? "?full=1" : ""}`, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "text/html", ...(base ? { "X-URL-Keep-Base": base } : {}) },
        body: `<html><body><article><h1>Paid</h1><p>${text}</p></article></body></html>`,
      });
    const lead = "The harbor ferry schedule changed again this week. ".repeat(4);
    const teaser = await json<BookmarkMutationResponse>(await capture(`${lead} Subscribe to continue reading.`));
    expect(teaser.item.article).toMatchObject({ status: "complete", preview: true });
    // The label is a guess, so publishing stays the owner's call.
    const published = await request(`http://localhost/bookmarks/${id}/share`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ article_id: teaser.item.article!.id }),
    });
    expect(published.status).toBe(200);

    // A reader upgrade leaves a public preview alone if the site sends a different teaser.
    const retry = await capture(lead.repeat(3) + " Log in to continue reading.", teaser.item.article!.id, true);
    const kept = captureResponseSchema.parse(await retry.json());
    expect(kept.outcome).toBe("failed_preserved");
    expect(kept.item.article?.id).toBe(teaser.item.article!.id);
    expect(kept.item.bookmark.share_url).toBeTruthy();
    const share = kept.item.bookmark.share_url!.split("/").pop();
    const publicCopy = await request("http://localhost/public/shares/" + share);
    expect(await publicCopy.json()).toMatchObject({ item: { preview: true } });

    const full = await json<BookmarkMutationResponse>(
      await capture("The whole story about the ferry schedule. ".repeat(40), teaser.item.article!.id, true),
    );
    expect(full.item.article).toMatchObject({ preview: false });
    const padded = `${"The harbor ferry schedule changed. ".repeat(60)} Subscribe to continue reading.`;
    expect((await json<{ outcome: string }>(await capture(padded, full.item.article!.id))).outcome).toBe(
      "review",
    );
  });

  it("lists the live reader link with each save and bumps the revision when it changes", async () => {
    const token = deviceToken();
    const headers = { Authorization: `Bearer ${token}` };
    const id = (await createBookmark(token, "https://example.com/listed")).item.bookmark.id;
    await processNextArticle();
    const articleId = store.getArticleContentByBookmarkId(user.id, id)!.id;
    const revision = async () =>
      (await json<{ revision: number }>(await request("http://localhost/sync/revision", { headers })))
        .revision;
    const listed = async (env = TEST_ENV) =>
      (
        await json<ManifestResponse>(
          await request("http://localhost/sync/manifest", { headers }, env),
        )
      ).items[0].bookmark.share_url;

    expect(await listed()).toBeNull();
    const before = await revision();
    const published = await json<{ item: { share_url: string } }>(
      await request(`http://localhost/bookmarks/${id}/share`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ article_id: articleId }),
      }),
    );
    expect(await listed()).toBe(published.item.share_url);
    const afterPublish = await revision();
    expect(afterPublish).toBeGreaterThan(before);
    // A server that stops publishing must not hand out links that no longer open.
    expect(await listed({ ...TEST_ENV, PUBLIC_SHARING: "false" })).toBeNull();

    await request(`http://localhost/bookmarks/${id}/share`, { method: "DELETE", headers });
    expect(await listed()).toBeNull();
    expect(await revision()).toBeGreaterThan(afterPublish);
  });

  it("finds the NYT app and plain article links in either order without merging other queries", async () => {
    const token = deviceToken();
    const tag = "?smid=nytcore-ios-share";
    const story = "https://www.nytimes.com/2026/12/14/news/story.html";
    for (const taggedFirst of [true, false]) {
      const path = taggedFirst ? story : story.replace("story.html", "other.html");
      const first = path + (taggedFirst ? tag : "");
      const second = path + (taggedFirst ? "" : tag);
      const original = await createBookmark(token, first);
      const again = await request("http://localhost/bookmarks", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ url: second, saved_via: "ios_share" }),
      });
      expect(again.status).toBe(200);
      expect((await json<BookmarkMutationResponse>(again)).item.bookmark).toMatchObject({
        id: original.item.bookmark.id, url: first,
      });
    }
    await createBookmark(token, story + tag + "&edition=2");
    await createBookmark(token, story + "?smid=other");
    await createBookmark(token, "https://example.com/story");
    await createBookmark(token, "https://example.com/story" + tag);
  });

  it("deletes only the selected bookmark even if an encoded URL looks the same", async () => {
    const token = deviceToken();
    const literal = await createBookmark(token, "https://example.com/a|b?[x]=a+b");
    const encoded = await createBookmark(token, "https://example.com/a%7Cb?%5Bx%5D=a+b");
    const id = literal.item.bookmark.id;
    const remove = () =>
      request("http://localhost/bookmarks/" + id, {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
      });
    expect((await remove()).status).toBe(204);
    expect(store.getBookmarkById(user.id, id)).toBeNull();
    expect(store.getBookmarkById(user.id, encoded.item.bookmark.id)).not.toBeNull();
    await createBookmark(token, literal.item.bookmark.url);
    const gone = await remove();
    expect(gone.status).toBe(404);
    // The iPhone app treats exactly this body as "already deleted".
    expect(await gone.json()).toMatchObject({ error: { code: "not_found" } });
    expect(store.getBookmarkByNormalizedUrl(user.id, literal.item.bookmark.normalized_url)).not.toBeNull();
  });

  it("creates revocable access tokens", async () => {
    const session = await web();
    const created = await json<{
      item: { id: string; current: boolean };
      token: string;
    }>(
      await request("http://localhost/tokens", {
        method: "POST",
        headers: {
          ...session,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "reader integration", kind: "read" }),
      }),
    );
    expect(created.item.current).toBe(false);
    expect(created.token.startsWith("uk_")).toBe(true);
    expect(
      (
        await request(`http://localhost/tokens/${created.item.id}`, {
          method: "DELETE",
          headers: { ...session },
        })
      ).status,
    ).toBe(204);
  });

  it("rejects unauthorized immutable body reads", async () => {
    const { token } = await login();
    const created = await createBookmark(token, "https://example.com/private");
    await processNextArticle();
    const article = store.getArticleContentByBookmarkId(user.id, created.item.bookmark.id);
    expect((await request(`http://localhost/articles/${article!.id}/body`)).status).toBe(401);
    expect(
      (
        await request(`http://localhost/articles/${article!.id}/body`, {
          headers: { Authorization: "Bearer invalid" },
        })
      ).status,
    ).toBe(401);
  });

  it("keeps manifest records scoped to their owner", async () => {
    const { token } = await login();
    const other: BookmarkRecord = {
      id: makeId(),
      userId: "other-user",
      url: "https://example.com/other",
      normalizedUrl: "https://example.com/other",
      bucket: "reading",
      title: "other",
      titleSource: "fallback",
      imageUrl: null,
      siteName: null,
      savedVia: "web",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    store.accounts.insertUser({ ...user, id: other.userId, email: "other@example.com" });
    store.insertBookmark(other);
    await createBookmark(token, "https://example.com/mine");

    const manifest = await json<ManifestResponse>(
      await request("http://localhost/sync/manifest", {
        headers: { Authorization: `Bearer ${token}` },
      }),
    );
    expect(manifest.items).toHaveLength(1);
    expect(manifest.items[0]?.bookmark.url).toBe("https://example.com/mine");
  });
});
