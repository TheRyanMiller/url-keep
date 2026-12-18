// Run after build:native. Use the shipped executable, a private browser profile and disposable data.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, webkit } from "playwright";

const count = process.argv.includes("--large") ? 25000 : 125;
const expire = process.argv.includes("--expiry");
const binary = resolve("apps/api/dist", process.platform === "win32" ? "url-keep.exe" : "url-keep");
const email = "reader@example.test";
const password = "test account only";
const link = "https://example.test/offline.mp4";
const id = n => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");

function seed(db) {
  const user = db.prepare("SELECT id FROM users WHERE owner=1").get().id;
  const save = db.prepare(`INSERT INTO bookmarks
    (id,user_id,url,normalized_url,bucket,title,title_source,saved_via,created_at,updated_at)
    VALUES (?,?,?,?,'reading',?,'client','web',?,?)`);
  const article = db.prepare(`INSERT INTO article_content
    (id,bookmark_id,user_id,title,content_html,word_count,author,extraction_status,content_source,created_at,updated_at)
    VALUES (?,?,?,?,?,300,'Reader','complete','server',?,?)`);
  const now = Date.now();
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
  for (let n = 1; n <= count; n++) {
    const date = new Date(now - n * 1000).toISOString();
    const url = "https://example.test/" + n;
    save.run(id(n), user, url, url, "Story " + n, date, date);
    article.run("2" + id(n).slice(1), id(n), user, "Story " + n,
      "<p>Saved on this device.</p>".repeat(60), date, date);
  }
  db.exec("COMMIT");
}

async function test(engine) {
  const dir = mkdtempSync(join(tmpdir(), "keep-offline-"));
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(done => probe.close(done));
  const origin = "http://127.0.0.1:" + port;
  const env = {
    HOME: dir, USERPROFILE: dir, DATA_DIR: dir, SystemRoot: process.env.SystemRoot,
    HOST: "127.0.0.1", PORT: String(port), PUBLIC_ORIGIN: origin, X_THREADS: "false",
  };
  let server, browser, db;
  async function start() {
    server = spawn(binary, ["serve"], { env, cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null || server.signalCode) throw new Error("Server exited");
      if (await fetch(origin + "/api/ready").then(r => r.ok, () => false)) return;
      await delay(100);
    }
    throw new Error("Server did not start");
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode) return;
    const exit = once(server, "exit");
    server.kill();
    await exit;
  }

  try {
    await start();
    const code = execFileSync(binary, ["setup"], { env, cwd: dir, encoding: "utf8" }).trim();
    const created = await fetch(origin + "/api/auth/redeem", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-URL-Keep": "1" },
      body: JSON.stringify({ email, password, code }),
    });
    assert.equal(created.status, 204);
    await stop();
    db = new DatabaseSync(join(dir, "keep.sqlite"));
    seed(db);
    await start();

    browser = await engine.launch();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(15000);
    const errors = [], writes = [];
    let manifests = 0;
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const { pathname } = new URL(request.url());
      if (pathname === "/api/sync/manifest") manifests++;
      if (pathname.startsWith("/api/bookmarks") && request.method() !== "GET") writes.push(request.method());
    });
    const button = name => page.getByRole("button", { name, exact: true });
    const story = title => page.getByText(title, { exact: true }).first();
    const menu = async (title, name) => {
      await button("options for " + title).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const metrics = {};
    let startTime = performance.now();
    function record(name) { metrics[name] = Math.round(performance.now() - startTime); }

    await page.goto(origin);
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    startTime = performance.now();
    await button("Sign in").click();
    await story("Story 1").waitFor();
    record("sign_in_to_list_ms");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise(done => navigator.serviceWorker.addEventListener("controllerchange", done, { once: true }));
      }
    });
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="available offline"]').length >= 20);
    record("recent_downloads_ms");
    await page.waitForFunction(n => document.querySelector(".chip-count")?.textContent === String(n),
      count, { timeout: 120000 });
    await page.getByText("Loading older saves…").waitFor({ state: "hidden" });
    record("full_list_ms");
    assert.equal(manifests, 1 + Math.ceil((count - 100) / 500));

    // A single edit from another phone must not refetch the entire library.
    manifests = 0;
    db.prepare("UPDATE bookmarks SET title='From elsewhere', title_source='user', updated_at=? WHERE id=?")
      .run(new Date().toISOString(), id(1));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await story("From elsewhere").waitFor();
    assert.equal(manifests, 0);

    // Changing density must keep the same row under the toolbar, even past the first page.
    if (count === 125 && !expire) {
      await story("Story 80").scrollIntoViewIfNeeded();
      await story("Story 95").evaluate(el => el.scrollIntoView({ block: "center" }));
      const anchor = await page.evaluate(() => {
        const top = document.querySelector(".library-header").getBoundingClientRect().bottom;
        const row = [...document.querySelectorAll(".bookmark-row")].find(el => el.getBoundingClientRect().top >= top - 1);
        return { id: row.dataset.bookmark, y: row.getBoundingClientRect().top };
      });
      // Moving keyboard focus into the sticky toolbar must leave the list in place.
      const settings = page.getByRole("link", { name: "settings", exact: true });
      const before = await page.evaluate(() => scrollY);
      await settings.focus();
      assert.equal(await page.evaluate(() => scrollY), before);
      await settings.press("Enter");
      await page.getByRole("switch", { name: "Compact list" }).click();
      await page.getByRole("link", { name: "Back to library" }).click();
      const restored = page.locator(`.bookmark-row.compact[data-bookmark="${anchor.id}"]`);
      await restored.waitFor();
      assert.ok(Math.abs((await restored.boundingBox()).y - anchor.y) < 3, "Lost the first visible save");
    }

    // The list and text must appear even if the radio is up and verification never answers.
    await stop();
    const blocked = Promise.withResolvers();
    const olderCopy = Promise.withResolvers();
    const stalled = createServer((request, response) => {
      if (request.url === "/api/auth/me") blocked.resolve();
      if (request.url === "/api/articles/2" + id(26).slice(1) + "/body") olderCopy.resolve(response);
      if (!request.url.startsWith("/api/")) response.writeHead(503).end();
    });
    stalled.listen(port, env.HOST);
    await once(stalled, "listening");
    startTime = performance.now();
    try {
      await page.reload({ waitUntil: "commit" });
      await story("From elsewhere").waitFor();
      record("stalled_server_list_ms");
      await story("From elsewhere").click();
      await page.locator(".reader-content").waitFor();
      await Promise.race([blocked.promise, delay(3000, null, { ref: false }).then(() => {
        throw new Error("Missing verification");
      })]);
      // Open a copy outside the automatic window. Keep navigation and local metadata
      // visible while the text is stalled, then drop the request with the radio still on.
      await page.getByRole("link", { name: "Back to reading list" }).click();
      await story("Story 26").click();
      await page.getByRole("heading", { name: "Story 26", exact: true }).waitFor({ timeout: 3000 });
      const response = await Promise.race([olderCopy.promise, delay(3000, null, { ref: false })]);
      assert.ok(response, "Expected a request for the older copy");
      response.writeHead(503).end();
      await story("This copy will download when you reconnect.").waitFor();
      await page.getByRole("link", { name: "Back to reading list" }).click();
      await story("From elsewhere").click();
      await page.locator(".reader-content").waitFor();
    } finally {
      const closed = once(stalled, "close");
      stalled.close();
      stalled.closeAllConnections();
      await closed;
    }

    // No server at all. Cover installed navigation, lazy routes and a false online signal.
    await page.reload({ waitUntil: "commit" });
    await page.locator(".reader-content").waitFor();
    // Also cover a radio that explicitly reports being offline in one engine.
    if (engine === chromium) await page.context().setOffline(true);
    await page.evaluate(() => {
      window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2);
      return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
    await page.reload({ waitUntil: "commit" });
    await page.locator(".reader-content").waitFor();
    await page.waitForFunction(() => {
      const progress = scrollY / (document.documentElement.scrollHeight - innerHeight);
      return progress > 0.4 && progress < 0.6;
    });
    const passage = await page.evaluate(() => scrollY);
    await button("Reading preferences").press("Enter");
    await button("Medium text size").focus();
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => scrollY), passage, "Reader controls moved the page");
    await page.goto(origin + "/settings");
    await story("offline reading").waitFor();
    await story("20 of " + count + " items on this device").waitFor();
    startTime = performance.now();
    await page.goto(origin + "/", { waitUntil: "commit" });
    await story("From elsewhere").waitFor();
    record("offline_list_ms");
    // Find the article we left halfway through, even with no connection.
    await page.getByRole("link", { name: /^Reading \d/ }).click();
    await button("in progress").click();
    await story("Story 2").waitFor({ state: "hidden" });
    await story("From elsewhere").waitFor();
    await button("unread").click();
    await story("From elsewhere").waitFor({ state: "hidden" });
    await story("Story 2").waitFor();
    await button("options for Story 2").press("ArrowDown");
    await page.getByRole("menuitem", { name: "Mark read", exact: true }).press("Enter");
    await story("Story 2").waitFor({ state: "hidden" });
    assert.ok(await button("options for Story 3").evaluate(el => el === document.activeElement));
    await button("read").click();
    await menu("Story 2", "Mark unread");
    await story("Story 2").waitFor({ state: "hidden" });
    assert.ok(await button("read").evaluate(el => el === document.activeElement));
    await page.getByRole("link", { name: /^All \d/ }).click();
    // Search beyond the recently opened rows while the server is unreachable.
    await button("open search").click();
    const search = page.getByRole("textbox", { name: "search" });
    startTime = performance.now();
    await search.fill("Story " + count);
    await story("Story " + count).waitFor();
    record("offline_search_ms");
    // A new keystroke can arrive before the previous URL change has rendered.
    await search.pressSequentially(" unmatched");
    const typed = "Story " + count + " unmatched";
    assert.equal(await search.inputValue(), typed);
    await page.waitForURL(url => url.searchParams.get("q") === typed);
    await page.getByRole("heading", { name: "No results" }).waitFor();
    await button("clear search").click();
    await button("Download queued for Story 26").waitFor();
    await button("Download Story 25 when online").click();
    await button("Download queued for Story 25").waitFor();
    await menu("From elsewhere", "Edit title");
    await page.getByRole("textbox", { name: "Title" }).fill("Renamed offline");
    await button("Save").click();
    await story("Renamed offline").waitFor();
    await menu("Story 2", "Delete");
    await button("Delete").click();
    await story("Story 2").waitFor({ state: "hidden" });
    await page.getByRole("link", { name: "Add link" }).click();
    await page.getByRole("textbox", { name: "Page address" }).fill(link);
    await button("Save").click();
    await page.locator("dialog").waitFor({ state: "hidden" });
    await page.reload({ waitUntil: "commit" });
    await story("Renamed offline").waitFor();
    await button("Download queued for Story 25").waitFor();
    assert.equal(await story("Story 2").count(), 0);
    assert.deepEqual(writes, []);

    if (expire) {
      db.prepare("UPDATE access_tokens SET expires_at=? WHERE kind='web'")
        .run(new Date(Date.now() - 60000).toISOString());
    }
    await start();
    if (engine === chromium) await page.context().setOffline(false);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    if (expire) {
      await button("Sign in").waitFor();
      await page.reload();
      await page.locator('input[name="email"]').fill(email);
      await page.locator('input[name="password"]').fill(password);
      await button("Sign in").click();
      await story("Story 3").waitFor();
    }
    await page.locator(".waiting-changes").waitFor({ state: "hidden" });
    if (!expire) {
      await page.getByRole("link", { name: /^Downloaded \d/ }).click();
      await story("Story 25").waitFor();
      await story("Story 26").waitFor();
      assert.equal(manifests, 0);

      // If storage fills between the response and the write, keep the live text
      // readable without marking it as downloaded or requesting it again.
      await page.goto(origin + "/", { waitUntil: "commit" });
      await story("Story 27").waitFor();
      const bodyId = "2" + id(27).slice(1);
      let attempts = 0;
      page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/articles/" + bodyId + "/body") attempts++;
      });
      await page.evaluate(article => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name === "article_bodies" && args[0]?.article_id === article)
            throw new DOMException("Storage full", "QuotaExceededError");
          return put.apply(this, args);
        };
      }, bodyId);
      await story("Story 27").click();
      await page.locator(".reader-content").waitFor();
      await page.getByText("Storage full.").waitFor();
      await page.getByRole("link", { name: "Back to reading list" }).click();
      await button("options for Story 27").click();
      await page.getByRole("menuitem", { name: "Download", exact: true }).waitFor();
      assert.equal(attempts, 1);
    }
    assert.equal(db.prepare("SELECT title FROM bookmarks WHERE id=?").get(id(1)).title, "Renamed offline");
    assert.equal(db.prepare("SELECT id FROM bookmarks WHERE id=?").get(id(2)), undefined);
    assert.equal(db.prepare("SELECT count(*) AS n FROM bookmarks WHERE url=?").get(link).n, 1);
    assert.deepEqual(writes, ["PATCH", "DELETE", "POST"]);
    assert.deepEqual(errors, []);
    console.log(engine.name(), count, "saves", metrics);
  } finally {
    await browser?.close();
    await stop();
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const engine of [chromium, webkit]) await test(engine);
