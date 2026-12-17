import { testDatabase } from "./test-database";
import { hash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "./store";
import { runOneNarrationCleanup } from "./cleanup";
import { authorizedNarrationAudio, getBookmarkNarration, requestNarration } from "./narration";
import { migrateCitationMetadata, migrateNarrationHints } from "./narration-text";
import type { ArticleContentRecord, ServerContext } from "./types";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const BOOKMARK_ID = "00000000-0000-4000-8000-000000000003";
const ARTICLE_ID = "00000000-0000-4000-8000-000000000004";
const AUDIO = new TextEncoder().encode("not a real mp3, but integrity-valid test bytes");
const AUDIO_SHA256 = hash("sha256", AUDIO);

afterEach(() => vi.unstubAllGlobals());
function environment(): ServerContext {
  const db = testDatabase(false).db;
  const now = "2026-08-30T12:00:00.000Z";
  db.batch([
    [
      "INSERT INTO users(id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
      USER_ID,
      "reader@example.com",
      "unused",
      now,
    ],
    [
      `INSERT INTO bookmarks(
        id, user_id, url, normalized_url, bucket, title, title_source,
        image_url, site_name, saved_via, created_at, updated_at
      ) VALUES (?, ?, 'https://example.com/article', 'https://example.com/article',
        'reading', 'Library label', 'user', NULL, 'Example', 'web', ?, ?)`,
      BOOKMARK_ID,
      USER_ID,
      now,
      now,
    ],
    [
      `INSERT INTO article_content(
        id, bookmark_id, user_id, title, content_html, word_count,
        author, published_date, extraction_status, failure_code,
        extracted_at, content_source, created_at, updated_at
      ) VALUES (?, ?, ?, 'Document title', ?, 16, NULL, NULL, 'complete', NULL,
        ?, 'server', ?, ?)`,
      ARTICLE_ID,
      BOOKMARK_ID,
      USER_ID,
      `<h1>Document title</h1><p>${"Narratable article sentence ".repeat(8)}</p>`,
      now,
      now,
      now,
    ],
  ]);
  return {
    DB: db,
    PUBLIC_ORIGIN: "https://keep.example",
    TOKEN_PEPPER: "x".repeat(32),
    NARRATION_SERVICE_ORIGIN: "https://narration.example.test",
    NARRATION_SERVICE_TOKEN: "service-token",
  };
}

describe("URL Keep narration domain", () => {
  it.each(["resume", "wrong range", "changed file", "corrupt", "ignored range", "short", "cancel"])(
    "downloads long recordings in bounded ranges (%s)",
    async (behavior) => {
      const env = environment();
      const part = 4 * 1024 * 1024;
      const audio = new Uint8Array(part + 123).fill(7);
      const digest = hash("sha256", audio);
      env.DB.run(
        "INSERT INTO narrations(id, article_id, service_job_id, text_sha256, status, engine_fingerprint, " +
          "audio_sha256, byte_size, duration_ms, created_at, updated_at, finished_at) " +
          "VALUES ('recording', ?, 'job', ?, 'ready', 'engine', ?, ?, 1234, 'now', 'now', 'now')",
        ARTICLE_ID, hash("sha256", "text"), digest, audio.length,
      );
      const ranges: (string | null)[] = [];
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        ranges.push(new Headers(init.headers).get("Range"));
        const start = ranges.length === 1 ? 0 : part;
        const end = Math.min(start + part, audio.length);
        const headers = new Headers({
          "Content-Type": "audio/mpeg",
          "Content-Length": String(end - start),
          "Content-Range": `bytes ${start}-${end - 1}/${audio.length}`,
          "X-Content-SHA256": digest,
          "X-Audio-Duration-Ms": "1234",
          "X-Engine-Fingerprint": "engine",
        });
        if (behavior === "ignored range") {
          headers.delete("Content-Range");
          headers.set("Content-Length", String(audio.length));
          return new Response(audio, { headers });
        }
        let bytes = audio.slice(start, end);
        if (start) {
          if (behavior === "wrong range") headers.set("Content-Range", `bytes 0-122/${audio.length}`);
          if (behavior === "changed file") headers.set("X-Content-SHA256", hash("sha256", "new"));
          if (behavior === "corrupt") bytes[0] = 0;
          if (behavior === "short") bytes = bytes.slice(0, 50);
          if (behavior === "resume" && ranges.length === 2) {
            return new Response(new ReadableStream({
              start(controller) { controller.enqueue(new Uint8Array([99])); },
              pull(controller) { controller.error(new TypeError("terminated")); },
            }), { status: 206, headers });
          }
        }
        return new Response(bytes, { status: 206, headers });
      });
      const response = await authorizedNarrationAudio(env, USER_ID, BOOKMARK_ID, new Headers(), "GET");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-length")).toBe(String(audio.length));
      expect(response.headers.has("content-range")).toBe(false);
      const first = `bytes=0-${part - 1}`;
      const last = `bytes=${part}-${audio.length - 1}`;
      expect(ranges).toEqual([first]);
      if (behavior === "cancel") await response.body!.cancel();
      else if (behavior === "resume" || behavior === "ignored range")
        expect(hash("sha256", await response.bytes())).toBe(digest);
      else await expect(response.bytes()).rejects.toThrow();
      if (behavior === "cancel" || behavior === "ignored range") expect(ranges).toEqual([first]);
      else if (behavior === "short" || behavior === "resume") expect(ranges).toEqual([first, last, last]);
      else expect(ranges).toEqual([first, last]);
      expect(getBookmarkNarration(env, USER_ID, BOOKMARK_ID)?.status).toBe("ready");
    },
  );

  it.each([true, false])("only recounts confirmed popups and preserves the archived copy (%s)", popup => {
    const { DB: db } = environment();
    const html = popup
      ? '<p>One<sup><a href="#fn1">1</a><span><p>Old note.</p></span></sup> more.</p>'
      : '<p>See https://example.org/source.</p>';
    const oldText = popup ? "Old note." : "See https://example.org/source.";
    db.run("UPDATE article_content SET content_html = ?", html);
    db.run("UPDATE bookmarks SET share_id = 'keep-this-share'");
    db.run(
      "INSERT INTO narrations(id, article_id, service_job_id, text_sha256, status, created_at, updated_at) " +
      "VALUES ('old', ?, 'old-job', ?, 'pending', 'now', 'now')",
      ARTICLE_ID, hash("sha256", "Document title.\n" + oldText),
    );
    const store = new Store(db);
    const revision = store.getSyncRevision(USER_ID);
    db.transaction(() => migrateCitationMetadata(db));
    expect(db.get("SELECT id, word_count, content_html FROM article_content")).toEqual({
      id: ARTICLE_ID, word_count: popup ? 2 : 16, content_html: html,
    });
    expect(db.get("SELECT share_id FROM bookmarks")).toEqual({ share_id: "keep-this-share" });
    expect(db.get("SELECT stale FROM narrations")).toEqual({ stale: Number(popup) });
    expect(store.getSyncRevision(USER_ID) > revision).toBe(popup);
    expect(db.get("SELECT 1 FROM narration_cleanup_jobs")).toBeNull();
  });

  it.each([true, false])(
    "replaces old audio on demand only if a hint was spoken (%s)",
    async (spoken) => {
      const env = environment();
      const db = env.DB;
      const store = new Store(db);
      const link = '<a href="/docs">notes\u2060<span>(opens in a new window)</span></a>';
      const html = spoken
        ? "<p>Read the " + link + ".</p>"
        : "<p>Read the notes.</p><table><tr><td>" + link + "</td></tr></table>";
      const clean = "Document title.\nRead the notes.";
      const oldText = spoken ? "Document title.\nRead the notes (opens in a new window)." : clean;
      db.run("UPDATE article_content SET content_html = ?", html);
      db.run("UPDATE bookmarks SET share_id = 'keep-this-share'");
      db.run(
        "INSERT INTO narrations(id, article_id, service_job_id, text_sha256, status, engine_fingerprint, " +
          "audio_sha256, byte_size, duration_ms, created_at, updated_at, finished_at) " +
          "VALUES ('old', ?, 'old-job', ?, 'ready', 'engine', ?, 10, 1000, 'now', 'now', 'now')",
        ARTICLE_ID,
        hash("sha256", oldText),
        AUDIO_SHA256,
      );
      const before = store.getSyncRevision(USER_ID);
      const provider = vi.fn(async (url: string, init: RequestInit) => {
        expect(init.method).toBe("PUT");
        expect(JSON.parse(String(init.body))).toEqual({
          text: clean,
          text_sha256: hash("sha256", clean),
        });
        return Response.json({ id: url.split("/").at(-1), status: "queued" });
      });
      vi.stubGlobal("fetch", provider);

      db.transaction(() => migrateNarrationHints(db));
      expect(provider).not.toHaveBeenCalled();
      expect(store.getSyncRevision(USER_ID)).toBe(before + Number(spoken));
      expect(store.getArticleBodyById(USER_ID, ARTICLE_ID)?.contentHtml).toBe(html);
      expect(db.get("SELECT share_id FROM bookmarks")).toEqual({ share_id: "keep-this-share" });
      expect(db.get("SELECT 1 FROM narration_cleanup_jobs")).toBeNull();
      const listed = store.listManifest(USER_ID, { limit: 1 }).items[0].narration;
      expect(listed?.id ?? null).toBe(spoken ? null : "old");
      expect(getBookmarkNarration(env, USER_ID, BOOKMARK_ID)?.id ?? null).toBe(
        spoken ? null : "old",
      );
      const requested = await requestNarration(env, USER_ID, BOOKMARK_ID);
      expect(requested.created).toBe(spoken);
      expect(provider).toHaveBeenCalledTimes(Number(spoken));
      expect(db.get("SELECT service_job_id FROM narration_cleanup_jobs")).toEqual(
        spoken ? { service_job_id: "old-job" } : null,
      );
    },
  );

  it("publishes once, invalidates with immutable article replacement, and cleans the service", async () => {
    const env = environment();
    const columns = env.DB.all<{ name: string }>("PRAGMA table_info(narrations)");
    expect(columns.map(({ name }) => name)).not.toContain("audio_key");
    expect(columns.map(({ name }) => name)).not.toContain("publish_started_at");
    const schema = env.DB.get<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'narrations'",
    );
    expect(schema?.sql).not.toContain("publishing");
    const calls: string[] = [];
    let serviceJobExists = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? "GET";
        calls.push(`${method} ${new URL(url).pathname}`);
        const jobId = new URL(url).pathname.split("/").at(-1)!;
        if (method === "DELETE") {
          serviceJobExists = false;
          return new Response(null, { status: 204 });
        }
        if (url.endsWith("/audio")) {
          const requestHeaders = new Headers(init?.headers);
          expect(requestHeaders.has("Cookie")).toBe(false);
          expect(requestHeaders.get("Accept-Encoding")).toBe("identity");
          const requestedRange = requestHeaders.get("Range");
          const ranged = requestedRange === "bytes=4-10";
          const body = ranged ? AUDIO.slice(4, 11) : AUDIO;
          return new Response(body, {
            status: ranged ? 206 : 200,
            headers: {
              "Content-Type": "audio/mpeg",
              "Content-Length": String(body.byteLength),
              "Accept-Ranges": "bytes",
              ...(ranged ? { "Content-Range": `bytes 4-10/${AUDIO.byteLength}` } : {}),
              "X-Content-SHA256": AUDIO_SHA256,
              "X-Audio-Duration-Ms": "1234",
              "X-Engine-Fingerprint": "sha256:engine",
            },
          });
        }
        if (method === "GET" && !serviceJobExists) {
          return Response.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
        }
        if (method === "PUT") serviceJobExists = true;
        return Response.json({
          id: jobId,
          status: "ready",
          engine_fingerprint: "sha256:engine",
          audio: {
            sha256: AUDIO_SHA256,
            byte_size: AUDIO.byteLength,
            duration_ms: 1234,
          },
        });
      }),
    );

    const requested = await requestNarration(env, USER_ID, BOOKMARK_ID);
    const duplicate = await requestNarration(env, USER_ID, BOOKMARK_ID);
    expect(duplicate.narration.id).toBe(requested.narration.id);

    const ready = getBookmarkNarration(env, USER_ID, BOOKMARK_ID);
    expect({ ready, calls }).toMatchObject({
      ready: { status: "ready", audioSha256: AUDIO_SHA256 },
    });
    expect(calls.filter((call) => call.startsWith("PUT "))).toHaveLength(1);
    const audio = await authorizedNarrationAudio(env, USER_ID, BOOKMARK_ID, new Headers(), "GET");
    expect(audio.headers.get("X-Content-SHA256")).toBe(AUDIO_SHA256);
    expect(audio.headers.get("X-Audio-Duration-Ms")).toBe("1234");
    expect(audio.headers.get("X-Engine-Fingerprint")).toBe("sha256:engine");
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(AUDIO);
    const partial = await authorizedNarrationAudio(
      env,
      USER_ID,
      BOOKMARK_ID,
      new Headers({ Range: "bytes=4-10", Cookie: "not-forwarded" }),
      "GET",
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("Content-Range")).toBe(`bytes 4-10/${AUDIO.byteLength}`);
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(AUDIO.slice(4, 11));

    const replacementId = "00000000-0000-4000-8000-000000000005";
    const now = "2026-08-30T12:05:00.000Z";
    const replacement: ArticleContentRecord = {
      id: replacementId,
      bookmarkId: BOOKMARK_ID,
      userId: USER_ID,
      title: "Replacement title",
      contentHtml: `<p>${"Replacement article sentence ".repeat(8)}</p>`,
      wordCount: 24,
      author: null,
      publishedDate: null,
      extractionStatus: "complete",
      failureCode: null,
      extractedAt: now,
      contentSource: "server",
      createdAt: now,
      updatedAt: now,
    };
    const write = new Store(env.DB).putServerArticleContent(replacement, undefined, ARTICLE_ID);
    expect(write.written).toBe(true);
    expect(
      env.DB.get<{ id: string }>("SELECT id FROM article_content WHERE bookmark_id = ?", BOOKMARK_ID),
    ).toEqual({ id: replacementId });
    expect(env.DB.get<{ count: number }>("SELECT COUNT(*) AS count FROM narrations")).toEqual({
      count: 0,
    });
    expect(
      env.DB.get<{
        count: number;
      }>("SELECT COUNT(*) AS count FROM narration_cleanup_jobs"),
    ).toEqual({ count: 1 });

    await runOneNarrationCleanup(env);
    expect(
      env.DB.get<{
        count: number;
      }>("SELECT COUNT(*) AS count FROM narration_cleanup_jobs"),
    ).toEqual({ count: 0 });
    expect(calls.filter((call) => call.startsWith("DELETE "))).toHaveLength(1);
  });

  it("distinguishes a new bookmark from a simultaneous duplicate with revision triggers enabled", async () => {
    const env = environment();
    const store = new Store(env.DB);
    const original = store.getBookmarkById(USER_ID, BOOKMARK_ID);
    const url = "https://example.com/another";
    const bookmark = { ...original!, id: crypto.randomUUID(), url, normalizedUrl: url };
    expect(store.insertBookmark(bookmark)).toBe(true);
    const revision = store.getSyncRevision(USER_ID);
    expect(store.insertBookmark({ ...bookmark, id: crypto.randomUUID() })).toBe(false);
    expect(store.getSyncRevision(USER_ID)).toBe(revision);
  });

  it("prefers loaded pages to server copies and protects a concurrent client capture", async () => {
    const env = environment();
    const store = new Store(env.DB);
    const server = store.getArticleContentByBookmarkId(USER_ID, BOOKMARK_ID);
    expect(server?.id).toBe(ARTICLE_ID);
    const loaded: ArticleContentRecord = {
      ...server!,
      id: crypto.randomUUID(),
      contentSource: "client",
    };
    expect(store.putClientArticleContent(loaded, undefined, null).written).toBe(false);
    expect(store.putClientArticleContent(loaded, undefined, ARTICLE_ID).written).toBe(true);
    const stale = { ...loaded, id: crypto.randomUUID() };
    expect(store.putClientArticleContent(stale, undefined, ARTICLE_ID).written).toBe(false);
    expect(store.getArticleContentByBookmarkId(USER_ID, BOOKMARK_ID)?.id).toBe(loaded.id);
    expect(store.putClientArticleContent(stale, undefined, loaded.id).written).toBe(true);
  });

  it("requeues a submitted job when article replacement wins the submission race", async () => {
    const env = environment();
    let releasePut!: () => void;
    let markPutStarted!: () => void;
    const putStarted = new Promise<void>((resolve) => {
      markPutStarted = resolve;
    });
    const putGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    let serviceJobExists = false;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url.pathname}`);
        if (method === "PUT") {
          markPutStarted();
          await putGate;
          serviceJobExists = true;
          return Response.json({ id: url.pathname.split("/").at(-1), status: "queued" });
        }
        if (method === "DELETE") {
          if (!serviceJobExists) {
            return Response.json({ error: { code: "not_found" } }, { status: 404 });
          }
          serviceJobExists = false;
          return new Response(null, { status: 204 });
        }
        throw new Error("unexpected service request");
      }),
    );

    const request = requestNarration(env, USER_ID, BOOKMARK_ID);
    await putStarted;
    const pending = env.DB.get<{ service_job_id: string }>(
      "SELECT service_job_id FROM narrations WHERE article_id = ?",
      ARTICLE_ID,
    );
    expect(pending?.service_job_id).toBeTruthy();

    const now = "2026-08-30T12:05:00.000Z";
    const replacement: ArticleContentRecord = {
      id: "00000000-0000-4000-8000-000000000006",
      bookmarkId: BOOKMARK_ID,
      userId: USER_ID,
      title: "Replacement title",
      contentHtml: `<p>${"Replacement article sentence ".repeat(8)}</p>`,
      wordCount: 24,
      author: null,
      publishedDate: null,
      extractionStatus: "complete",
      failureCode: null,
      extractedAt: now,
      contentSource: "server",
      createdAt: now,
      updatedAt: now,
    };
    expect(new Store(env.DB).putServerArticleContent(replacement, undefined, ARTICLE_ID).written).toBe(
      true,
    );

    expect(await runOneNarrationCleanup(env)).toBe(true);
    expect(
      env.DB.get<{
        count: number;
      }>("SELECT COUNT(*) AS count FROM narration_cleanup_jobs"),
    ).toEqual({ count: 0 });

    releasePut();
    await expect(request).rejects.toMatchObject({
      code: "article_changed",
      status: 409,
      retryable: true,
    });
    expect(env.DB.get<{ count: number }>("SELECT COUNT(*) AS count FROM narrations")).toEqual({
      count: 0,
    });
    expect(
      env.DB.get<{
        service_job_id: string;
      }>("SELECT service_job_id FROM narration_cleanup_jobs"),
    ).toEqual({ service_job_id: pending!.service_job_id });

    expect(await runOneNarrationCleanup(env)).toBe(true);
    expect(serviceJobExists).toBe(false);
    expect(calls.filter((call) => call.startsWith("DELETE "))).toHaveLength(2);
  });
});

it("SQLite keeps manual edits, finishes pending captures and rolls back failed replacement batches", () => {
  const env = environment();
  const store = new Store(env.DB);
  const previous = store.getArticleContentByBookmarkId(USER_ID, BOOKMARK_ID);
  const stale = store.getBookmarkById(USER_ID, BOOKMARK_ID);
  store.rename(USER_ID, BOOKMARK_ID, "My edited title", new Date().toISOString());
  env.DB.run("INSERT INTO extraction_jobs(bookmark_id,next_at) VALUES(?,0)", BOOKMARK_ID);
  const next = { ...previous!, id: crypto.randomUUID(), contentSource: "client" as const };
  expect(store.putClientArticleContent(next, stale!, ARTICLE_ID)).toEqual({ written: true });
  expect(store.getBookmarkById(USER_ID, BOOKMARK_ID)?.title).toBe("My edited title");
  expect(env.DB.get("SELECT * FROM extraction_jobs")).toBeNull();
  env.DB.run("UPDATE users SET max_bytes=1 WHERE id=?", USER_ID);
  expect(() =>
    store.putClientArticleContent({ ...next, id: crypto.randomUUID() }, stale!, next.id),
  ).toThrow();
  expect(store.getArticleContentByBookmarkId(USER_ID, BOOKMARK_ID)?.id).toBe(next.id);
});
