import {
  transferRecordSchema,
  loginResponseSchema,
  createTokenResponseSchema,
  codeSchema,
  manifestResponseSchema,
  meResponseSchema,
  bookmarkShareResponseSchema,
} from "@url-keep/shared";
import { expect, it, vi } from "vitest";
import { api } from "./app";
import { testDatabase } from "./test-database";
import { runOneExtraction } from "./jobs";
import { saveBookmark } from "./save";
import { makeOpaqueToken, hashToken } from "./utils";

import { publicHost } from "./network";
import { streamLibrary } from "./export";
import { issueSetup } from "./accounts";
import { configuration, describeInstance } from "./instance";

function server() {
  const store = testDatabase(false);
  const origin = "https://keep.example";
  const env = {
    PUBLIC_ORIGIN: origin,
    TOKEN_PEPPER: makeOpaqueToken(),
    DB: store.db,
    PUBLIC_SHARING: "true",
  };
  const app = api();
  const call = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
    app.request(
      origin + "/api" + path,
      {
        method,
        headers: { Origin: origin, "X-URL-Keep": "1", "Content-Type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
      env,
    );
  return { store, env, call, setup: issueSetup(store.db, env.TOKEN_PEPPER) };
}
const owner = { email: "owner@example.com", password: "the owner password", client_name: "test" };
const member = { ...owner, email: "member@example.com" };
const snapshot = {
  version: 1,
  title: "Private",
  url: "https://example.test/story",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  article: {
    title: "Private",
    updated_at: "2026-01-01T00:00:00.000Z",
    author: null,
    published_date: null,
    // Nothing in this body says so: the label travels with the copy.
    preview: true,
    html: "<p>Private body</p>",
  },
};
const bearer = (token: string) => ({ Authorization: "Bearer " + token });
const cookie = (res: Response) => ({ Cookie: res.headers.get("Set-Cookie")!.split(";")[0] });

it("accepts eight characters without composition rules for new and changed passwords", async () => {
  const { setup, call } = server();
  const account = { ...owner, password: "abcdefgh" };
  const claim = (password: string) =>
    call("/auth/redeem", "POST", {}, { ...account, password, code: setup });
  expect((await claim("abcdefg")).status).toBe(400);
  expect((await claim(account.password)).status).toBe(204);
  const headers = cookie(await call("/auth/session", "POST", {}, account));
  const change = (password: string) =>
    call("/auth/password", "PATCH", headers, {
      current_password: account.password,
      new_password: password,
    });
  expect((await change("1234567")).status).toBe(400);
  expect((await change("12345678")).status).toBe(204);
  const updated = { ...account, password: "12345678" };
  expect((await call("/auth/session", "POST", {}, updated)).status).toBe(200);
});

it("claims an owner once, validates web requests and revokes all credentials on recovery", async () => {
  const { setup, call, store } = server();
  const discovery = await call("/instance", "GET", { Host: "www.keep.example" });
  expect(discovery.status).toBe(200);
  expect(discovery.headers.get("Content-Location")).toBe("https://keep.example/api/instance");
  expect((await call("/auth/session", "POST", { Origin: "https://wrong.example" }, owner)).status).toBe(
    403,
  );
  expect((await call("/auth/redeem", "POST", {}, { ...owner, code: setup })).status).toBe(204);
  expect((await call("/auth/redeem", "POST", {}, { ...member, code: setup })).status).toBe(400);
  const web = await call("/auth/session", "POST", {}, owner);
  expect(web.headers.get("set-cookie")).toMatch(/Secure/);
  expect(await web.json()).not.toHaveProperty("token");
  const headers = cookie(web);
  expect((await call("/bookmarks", "POST", { ...headers, "X-URL-Keep": "" }, {})).status).toBe(403);
  expect((await call("/sync/manifest", "GET", { ...headers, "X-URL-Keep-User": "wrong" })).status).toBe(
    401,
  );
  const device = bearer(
    loginResponseSchema.parse(await (await call("/auth/login", "POST", {}, owner)).json()).token,
  );
  expect((await call("/tokens", "GET", device)).status).toBe(403);
  const create = async (kind: string) =>
    bearer(
      createTokenResponseSchema.parse(
        await (await call("/tokens", "POST", headers, { kind, name: kind })).json(),
      ).token,
    );
  const read = await create("read"),
    save = await create("save");
  expect((await call("/sync/manifest", "GET", read)).status).toBe(200);
  expect((await call("/bookmarks", "POST", read, {})).status).toBe(403);
  expect((await call("/sync/manifest", "GET", save)).status).toBe(403);
  expect(
    (await call("/bookmarks", "POST", save, { url: "https://example.test/", saved_via: "web" })).status,
  ).toBe(201);
  store.db.run("UPDATE access_tokens SET expires_at='' WHERE kind='read'");
  expect((await call("/sync/manifest", "GET", read)).status).toBe(401);
  const { code } = codeSchema.parse(
    await (await call("/admin/codes", "POST", headers, { email: owner.email, kind: "recover" })).json(),
  );
  const input = { ...owner, password: "new pass", code };
  expect((await call("/auth/redeem", "POST", {}, input)).status).toBe(204);
  expect((await call("/auth/redeem", "POST", {}, input)).status).toBe(400);
  for (const h of [headers, device, save]) expect((await call("/auth/me", "GET", h)).status).toBe(401);
  expect((await call("/auth/login", "POST", {}, owner)).status).toBe(401);
  expect((await call("/auth/login", "POST", {}, input)).status).toBe(200);
});

it("isolates private resources, bounds storage, gates sharing and queues recording deletion", async () => {
  const { setup, env, call, store } = server();
  await call("/auth/redeem", "POST", {}, { ...owner, code: setup });
  const a = cookie(await call("/auth/session", "POST", {}, owner));
  const { code } = codeSchema.parse(
    await (await call("/admin/codes", "POST", a, { email: member.email, kind: "invite" })).json(),
  );
  expect((await call("/auth/redeem", "POST", {}, { ...member, code })).status).toBe(204);
  const b = cookie(await call("/auth/session", "POST", {}, member));
  expect((await call("/admin/codes", "POST", b, { email: member.email, kind: "recover" })).status).toBe(
    403,
  );
  expect((await call("/account/import", "POST", b, snapshot)).status).toBe(200);
  const {
    items: [{ bookmark, article }],
  } = manifestResponseSchema.parse(await (await call("/sync/manifest", "GET", b)).json());
  const path = "/bookmarks/" + bookmark.id;
  const tokenId = meResponseSchema.parse(await (await call("/auth/me", "GET", b)).json()).token_info.id;
  const articleId = { article_id: article!.id };
  expect(
    manifestResponseSchema.parse(await (await call("/sync/manifest", "GET", a)).json()).items,
  ).toEqual([]);
  for (const [key, method, body] of [
    ["/tokens/" + tokenId, "DELETE"],
    ["/articles/" + article!.id + "/body", "GET"],
    [path, "PATCH", { title: "changed" }],
    [path, "DELETE"],
    [path + "/capture", "PUT", "test"],
    [path + "/extract", "POST"],
    [path + "/share", "GET"],
    [path + "/share", "PUT", articleId],
    [path + "/share", "DELETE"],
  ] as const)
    expect((await call(key, method, a, body)).status, key).toBe(404);
  expect((await call(path + "/narration", "PUT", b)).status).toBe(404);
  expect(store.db.get("SELECT count(*) AS n FROM narrations")).toEqual({ n: 0 });
  const { item } = bookmarkShareResponseSchema.parse(
    await (await call(path + "/share", "PUT", b, articleId)).json(),
  );
  const share = "/public/shares/" + item.share_url!.split("/").at(-1);
  expect((await call(share + "/body")).status).toBe(200);
  env.PUBLIC_SHARING = "false";
  for (const key of [share, share + "/body", path + "/share"])
    expect((await call(key, "GET", b)).status).toBe(404);
  Object.assign(env, {
    NARRATION_SERVICE_ORIGIN: "https://audio.example",
    NARRATION_SERVICE_TOKEN: "token",
  });
  for (const [suffix, method] of [
    ["", "PUT"],
    ["", "GET"],
    ["/retry", "POST"],
    ["/audio", "GET"],
  ])
    expect((await call(path + "/narration" + suffix, method, a)).status).toBe(404);
  store.db.run("UPDATE users SET max_bytes=1 WHERE owner=0");
  expect(
    (await call("/account/import", "POST", b, { ...snapshot, url: "https://other.test" })).status,
  ).toBe(409);
  expect(
    manifestResponseSchema.parse(await (await call("/sync/manifest", "GET", b)).json()).items,
  ).toHaveLength(1);
  store.db.run(
    `INSERT INTO narrations(id,article_id,service_job_id,text_sha256,status,created_at,updated_at)
      VALUES('id',?,'recording',?,'pending','now','now')`,
    article!.id,
    "a".repeat(64),
  );
  expect((await call("/account", "DELETE", b, member)).status).toBe(204);
  expect(store.db.get("SELECT service_job_id FROM narration_cleanup_jobs")).toEqual({
    service_job_id: "recording",
  });
  expect((await call("/auth/me", "GET", b)).status).toBe(401);
  expect((await call("/auth/me", "GET", a)).status).toBe(200);
});

it("throttles before performing expensive login work and rejects malformed configuration", async () => {
  const { env, call } = server();
  expect(() => configuration({ ...env, PUBLIC_ORIGIN: "https://example.com/private" })).toThrow();
  expect(() => configuration({ ...env, NARRATION_SERVICE_TOKEN: "unused" })).toThrow();
  env.DB.run(
    "INSERT INTO rate_limits VALUES(?,12,?)",
    hashToken("account:" + owner.email, env.TOKEN_PEPPER),
    Date.now(),
  );
  expect((await call("/auth/login", "POST", {}, owner)).status).toBe(429);
});

it("leases durable extraction once, retries transient failure, and keeps a concurrent rename", async () => {
  const store = testDatabase();
  saveBookmark(store, "user-1", { url: "https://example.test/", saved_via: "ios_share" });
  const bookmark = store.getBookmarkByNormalizedUrl("user-1", "https://example.test/")!;
  const fetchPage = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation(async () => {
      store.rename("user-1", bookmark.id, "Hand edited", new Date().toISOString());
      return new Response(
        "<html><head><title>Original</title></head><body><article><p>" +
          "Long enough article text. ".repeat(30) +
          "</p></article></body></html>",
        { headers: { "Content-Type": "text/html" } },
      );
    });
  const env = { DB: store.db, FETCH_PAGE: fetchPage };
  expect(await runOneExtraction(env)).toBe(false);
  const due = () => store.db.run("UPDATE extraction_jobs SET next_at=0");
  due();
  await Promise.all([runOneExtraction(env), runOneExtraction(env)]);
  expect(fetchPage).toHaveBeenCalledTimes(1);
  due();
  await runOneExtraction(env);
  expect(store.getBookmarkById("user-1", bookmark.id)).toMatchObject({
    title: "Hand edited",
    titleSource: "user",
    extractionStatus: "complete",
  });
  expect(store.db.get("SELECT * FROM extraction_jobs")).toBeNull();
});
it("restricts extraction destinations including IPv6 and special-use addresses", () => {
  for (const host of [
    "127.0.0.1",
    "10.0.0.2",
    "169.254.0.1",
    "[::1]",
    "[::ffff:192.168.1.1]",
    "localhost",
    "printer.local",
    "intranet",
  ])
    expect(publicHost(host), host).toBe(false);
  expect(publicHost("news.example")).toBe(true);
});

it("reflects a pending job and then a terminal failure in the next library revision", async () => {
  const store = testDatabase();
  await saveBookmark(store, "user-1", { url: "https://news.example/story", saved_via: "web" });
  const manifest = () => store.listManifest("user-1", { limit: 10 }).items[0];
  expect(manifest().bookmark.extractionStatus).toBe("pending");
  const revision = store.getSyncRevision("user-1");
  await runOneExtraction({ DB: store.db, FETCH_PAGE: async () => new Response(null, { status: 403 }) });
  expect(store.getSyncRevision("user-1")).toBeGreaterThan(revision);
  const { bookmark, content } = manifest();
  expect(bookmark.extractionStatus).toBe("failed");
  expect(content?.failureCode).toBe("access_denied");
  store.ensureJob(bookmark);
  expect(manifest().bookmark.extractionStatus).toBe("pending");
});

it("streams a private snapshot across writes and round trips it into an empty account", async () => {
  const { setup, env, call, store } = server();
  await call("/auth/redeem", "POST", {}, { ...owner, code: setup });
  const a = cookie(await call("/auth/session", "POST", {}, owner));
  const { code } = codeSchema.parse(
    await (await call("/admin/codes", "POST", a, { email: member.email, kind: "invite" })).json(),
  );
  await call("/auth/redeem", "POST", {}, { ...member, code });
  const b = cookie(await call("/auth/session", "POST", {}, member));
  const user = meResponseSchema.parse(await (await call("/auth/me", "GET", a)).json()).user.id;
  const path = `/account/export?account=${user}&epoch=${describeInstance(env).epoch}&format=`;
  expect((await call(path + "ndjson", "GET", b)).status).toBe(403);
  expect((await call(path + "ndjson&epoch=other", "GET", {})).status).toBe(401);
  expect((await call(path.replace("epoch=", "epoch=wrong") + "ndjson", "GET", a)).status).toBe(403);
  const first = { ...snapshot, title: "Me & <you>" };
  await call("/account/import", "POST", a, first);
  await call("/account/import", "POST", b, { ...snapshot, url: "https://other.example/" });
  store.db.run("UPDATE bookmarks SET share_id='private-share-token' WHERE user_id=?", user);
  const response = await call(path + "ndjson", "GET", a);
  expect(response.headers.get("Content-Disposition")).toContain("url-keep.ndjson");
  expect((await call(path + "ndjson", "GET", a)).status).toBe(429);
  await call("/account/import", "POST", a, { ...snapshot, url: "https://new.example/", article: null });
  const result = await response.text();
  expect(JSON.parse(result)).toEqual(first);
  expect(await (await call("/account/import", "POST", b, JSON.parse(result))).json()).toEqual({
    created: true,
  });
  const html = await (await call(path + "html", "GET", a)).text();
  expect(html).toContain("Me &amp; &lt;you&gt;");
  expect(html).toContain("https://new.example/");
  expect(html).not.toMatch(/private-share-token|Private body|other.example/);
  const video = { ...snapshot, article: null, url: "https://youtu.be/AbCdEfGhI01",
    watch: {position: 49, duration: 210, watched: false} };
  await call("/account/import", "POST", a, video);
  expect(await (await call("/videos/progress", "GET", b)).json()).toEqual({items:[]});
  const all = (await (await call(path + "ndjson", "GET", a)).text()).trim().split("\n");
  const records = all.map((line) => transferRecordSchema.parse(JSON.parse(line)));
  expect(records).toHaveLength(3);
  const saved = records.find(row => row.url === video.url);
  expect(saved).toEqual(video);
  await call("/account/import", "POST", b, saved);
  expect(await (await call("/videos/progress", "GET", b)).json()).toMatchObject({items:[video.watch]});
});

it("round trips a migrated reader copy separately from a video with the same provider ID", async () => {
  const { setup, env, call, store } = server();
  await call("/auth/redeem", "POST", {}, { ...owner, code: setup });
  const headers = cookie(await call("/auth/session", "POST", {}, owner));
  const user = meResponseSchema.parse(await (await call("/auth/me", "GET", headers)).json()).user.id;
  const path = `/account/export?account=${user}&epoch=${describeInstance(env).epoch}&format=ndjson`;
  const url = "https://www.youtube.com/live/Abcd1234567";
  // A complete transcript kept its page URL when the video migration ran.
  await call("/account/import", "POST", headers, snapshot);
  store.db.run("UPDATE bookmarks SET url=?,normalized_url=? WHERE user_id=?", url, url, user);
  const transcript = await (await call(path, "GET", headers)).json();
  expect(transcript).toEqual({ ...snapshot, url });
  store.db.run("DELETE FROM bookmarks WHERE user_id=?", user);
  const video = { ...snapshot, url: "https://youtu.be/Abcd1234567", article: null };
  for (const item of [video, transcript]) {
    const imported = await call("/account/import", "POST", headers, item);
    expect(await imported.json()).toEqual({ created: true });
  }
  const copy = store.getBookmarkByNormalizedUrl(user, url)!;
  expect(copy).toMatchObject({ bucket: "reading", extractionStatus: "complete" });
  expect(store.db.all("SELECT bookmark_id FROM video_metadata")).toHaveLength(1);
  const lines = (await (await call(path, "GET", headers)).text()).trim().split("\n");
  expect(lines.map((line) => JSON.parse(line))).toEqual(expect.arrayContaining([transcript, video]));
  expect((await call("/bookmarks/" + copy.id, "DELETE", headers)).status).toBe(204);
  expect(await (await call(path, "GET", headers)).json()).toEqual(video);
});

it("streams large libraries a record at a time and releases readers on cancellation and error", async () => {
  const { setup, env, call, store } = server();
  await call("/auth/redeem", "POST", {}, { ...owner, code: setup });
  const a = cookie(await call("/auth/session", "POST", {}, owner));
  const user = meResponseSchema.parse(await (await call("/auth/me", "GET", a)).json()).user.id;
  const path = `/account/export?account=${user}&epoch=${describeInstance(env).epoch}&format=ndjson`;
  const open = async () => (await call(path, "GET", a)).body!.getReader();
  store.db.run(
    `WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<320)
    INSERT INTO bookmarks(id,user_id,url,normalized_url,bucket,title,title_source,created_at,updated_at,saved_via)
    SELECT n,?,'https://example.org/'||n,n,'reading','Story','user',?,?,'web' FROM numbers`,
    user,
    snapshot.created_at,
    snapshot.updated_at,
  );
  store.db.run(
    `INSERT INTO article_content(id,bookmark_id,user_id,title,content_html,extraction_status,created_at,updated_at)
    SELECT id,id,user_id,title,?,'complete',created_at,updated_at FROM bookmarks`,
    "<p>" + "x".repeat(100_000) + "</p>",
  );
  const request = new AbortController();
  const interrupted = streamLibrary(store.db.connection, user, false, request.signal)!.getReader();
  const pending = interrupted.read();
  request.abort();
  expect((await pending).done).toBe(true);
  const canceled = await open();
  await canceled.read();
  await canceled.cancel();
  const reader = await open();
  store.db.run("UPDATE bookmarks SET updated_at='bad date'");
  let count = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    expect(value.length).toBeGreaterThan(100000);
    expect(value.length).toBeLessThan(101000);
    count++;
  }
  expect(count).toBe(320);
  const invalid = await open();
  await expect(invalid.read()).rejects.toThrow("Unable to export a library record");
  store.db.run("UPDATE bookmarks SET updated_at=?", snapshot.updated_at);
  const resumed = await open();
  expect((await resumed.read()).done).toBe(false);
  await resumed.cancel();
  expect(store.db.get("PRAGMA wal_checkpoint(TRUNCATE)")).toMatchObject({ busy: 0 });
});
