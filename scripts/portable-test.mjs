import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const dir = mkdtempSync(join(tmpdir(), "keep-"));
const filename = process.platform === "win32" ? "url-keep.exe" : "url-keep";
const nodePackage = process.argv[2] === "--node";
const binary = nodePackage ? process.execPath : join(dir, filename);
const prefix = nodePackage ? [join(dir, "node_modules", pkg.name, pkg.bin["url-keep"])] : [];
const swiftClient = !nodePackage && process.platform === "darwin" ? join(dir, "keep-client") : null;
const cwd = join(dir, "empty working directory");
mkdirSync(cwd);
const env = {
  HOME: dir,
  USERPROFILE: dir,
  SystemRoot: process.env.SystemRoot,
  TEMP: dir,
  TMP: dir,
  PATH: join(dir, "no-runtime"),
  HOST: "127.0.0.1",
  PUBLIC_SHARING: "true",
};
let origin, url;
async function connect() {
  const probe = createServer();
  probe.listen(0, env.HOST);
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  env.PORT = String(port);
  env.PUBLIC_ORIGIN = origin = "http://127.0.0.1:" + port;
  url = origin + "/api";
}
await connect();
const cli = (...args) =>
  execFileSync(binary, [...prefix, ...args], { env, cwd, encoding: "utf8", stdio: "pipe" }).trim();
let server;
async function start(...args) {
  server = spawn(binary, [...prefix, ...args], { env, cwd, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  server.stdout.on("data", (data) => {
    output += data;
  });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null || server.signalCode) throw new Error("Server exited");
    assert.doesNotMatch(output, /uk_[a-f0-9]{64}/);
    if (
      output.includes("URL Keep ready at " + origin) &&
      (await fetch(url + "/ready")
        .then((r) => r.ok)
        .catch(() => false))
    )
      return;
    await delay(100);
  }
  throw new Error("Server never became ready");
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const exit = once(server, "exit");
  server.kill();
  await exit;
}
const credentials = { email: "owner@example.com", password: "testing password", client_name: "smoke" };
const headers = { "Content-Type": "application/json", "X-URL-Keep": "1" };
async function post(path, body, extra = {}) {
  return fetch(url + path, {
    method: "POST",
    headers: { ...headers, Origin: origin, ...extra },
    body: JSON.stringify(body),
  });
}
async function login(details = credentials) {
  const response = await post("/auth/session", details);
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  return { Cookie: cookie.split(";")[0] };
}
async function info() {
  const instance = await fetch(url + "/instance");
  assert.equal(instance.headers.get("content-location"), url + "/instance");
  return instance.json();
}
async function read(cookie) {
  const response = await fetch(url + "/sync/manifest", { headers: cookie });
  assert.equal(response.headers.get("content-encoding"), "gzip");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const manifest = await response.json();
  assert.equal(manifest.items.length, 2);
  const article = manifest.items.find((row) => row.bookmark.url.includes("news.example"));
  const copy = await fetch(url + "/articles/" + article.article.id + "/body", { headers: cookie });
  assert.equal(copy.headers.get("content-encoding"), "gzip");
  assert.equal(copy.headers.get("cache-control"), "private, no-store");
  assert.match(await copy.text(), /Subscriber article/);
  const id = manifest.items.find((row) => row !== article).article.id;
  const body = await (await fetch(url + "/articles/" + id + "/body", { headers: cookie })).text();
  assert.match(body, /Test snapshot/);
  assert.doesNotMatch(body, /script/);
}
try {
  if (nodePackage) {
    const tarball = resolve("dist", `${pkg.name}-${pkg.version}.tgz`);
    execFileSync(process.execPath, [
      process.env.npm_execpath, "install", "--offline", "--ignore-scripts", "--no-audit",
      "--no-fund", "--prefix", dir, tarball,
    ], { cwd: dir, stdio: "inherit" });
    assert.ok(existsSync(join(dir, "node_modules", ".bin", process.platform === "win32" ? "url-keep.cmd" : "url-keep")));
  } else {
    copyFileSync(process.argv[2] || join("apps", "api", "dist", filename), binary);
  }
  if (swiftClient) {
    execFileSync("swiftc", [
      "apps/ios/Shared/KeepClient.swift",
      "apps/ios/Shared/Outbox.swift",
      "apps/ios/App/LibraryAPI.swift",
      "apps/ios/App/NarrationAPI.swift",
      "apps/ios/App/XThread.swift",
      "apps/ios/App/LibraryFiles.swift",
      "apps/ios/App/VideoLibrary.swift",
      "scripts/ClientSmoke.swift",
      "-o",
      swiftClient,
    ]);
  }
  assert.match(cli("version"), /^URL Keep \d+\./);
  assert.match(cli("--help"), /setup/);
  assert.throws(() => cli("doctor"), /No library/);
  assert.throws(() => cli("backup", join(dir, "missing")), /No library/);
  assert.equal(existsSync(join(dir, ".url-keep")), false);
  const started = performance.now();
  await start();
  console.log("Isolated startup in", Math.round(performance.now() - started), "ms");
  assert.match(cli("doctor", "--live"), /Ready/);
  assert.match(cli("doctor"), /integrity OK/);
  const page = await fetch(origin + "/read/something");
  assert.equal(page.headers.get("cache-control"), "no-cache");
  const html = await page.text();
  assert.match(html, /<!doctype html>/i);
  for (const suffix of ["css", "js"]) {
    const name = html.match(new RegExp('"/assets/[^"]+\\.' + suffix + '"'))[0].slice(1, -1);
    const asset = await fetch(origin + name);
    assert.match(asset.headers.get("content-type"), suffix === "css" ? /css/ : /javascript/);
    assert.match(asset.headers.get("cache-control"), /immutable/);
    assert.match(asset.headers.get("vary"), /Accept-Encoding/i);
    assert.equal(asset.headers.get("content-encoding"), "gzip");
    const plain = await fetch(origin + name, { headers: { "Accept-Encoding": "gzip;q=0, identity" } });
    assert.equal(plain.headers.get("content-encoding"), null);
    assert.ok((await asset.text()) === (await plain.text()));
  }
  const player = await fetch(origin + "/player.html");
  assert.match(player.headers.get("content-security-policy"), /frame-ancestors 'self'/);
  assert.match(await player.text(), /player.js/);
  assert.match((await fetch(origin + "/player.js")).headers.get("content-type"), /javascript/);
  const workerResponse = await fetch(origin + "/sw.js");
  assert.equal(workerResponse.headers.get("cache-control"), "no-cache");
  const worker = await workerResponse.text();
  assert.match(worker, /const VERSION/);
  assert.ok(worker.includes("/url-keep-logo.svg"));
  assert.equal((await fetch(url + "/nonesuch")).ok, false);
  const logo = await fetch(origin + "/url-keep-logo.svg");
  assert.equal(logo.headers.get("Content-Type")?.split(";")[0], "image/svg+xml");
  const before = await info();
  assert.equal(before.setup_required, true);
  const oldCode = cli("setup");
  const link = new URL(cli("setup", "--link"));
  assert.equal(link.origin, origin);
  assert.equal(link.pathname, "/login");
  assert.equal(link.search, "");
  assert.match(link.hash, /^#setup=uk_[0-9a-f]{64}$/);
  assert.equal((await post("/auth/redeem", { ...credentials, code: oldCode })).status, 400);
  const code = link.hash.slice("#setup=".length);
  assert.equal((await post("/auth/redeem", { ...credentials, code })).status, 204);
  assert.throws(() => cli("setup"), /Already initialized/);
  const cookie = await login();
  const member = { ...credentials, email: "member@example.com" };
  const invite = cli("invite", member.email);
  assert.equal((await post("/auth/redeem", { ...member, code: invite })).status, 204);
  const other = await login(member);
  const device = await (await post("/auth/login", { ...credentials, client_name: "phone" })).json();
  const phone = { Authorization: "Bearer " + device.token };
  const articleUrl = "https://news.example/saved";
  if (swiftClient) execFileSync(swiftClient, [origin], { stdio: "inherit" });
  const { item } = await (
    await post("/bookmarks", { saved_via: "ios_share", url: articleUrl }, phone)
  ).json();
  const capture = await fetch(url + "/bookmarks/" + item.bookmark.id + "/capture", {
    method: "PUT",
    headers: {
      ...phone,
      "Content-Type": "text/html",
      ...(item.article && { "X-URL-Keep-Base": item.article.id }),
    },
    body: "<article><h1>Example</h1><p>" + "Subscriber article. ".repeat(50) + "</p></article>",
  });
  const upload = await capture.json();
  assert.equal(upload.outcome, swiftClient ? "review" : "captured");
  const captured = upload.item.article;
  assert.equal(captured.status, "complete");
  const path = "/bookmarks/" + item.bookmark.id;
  assert.equal(
    (await fetch(url + "/articles/" + captured.id + "/body", { headers: other })).status,
    404,
  );
  assert.equal((await fetch(url + path + "/share", { headers: other })).status, 404);
  const share = await fetch(url + path + "/share", {
    method: "PUT",
    headers: { ...headers, Origin: origin, ...cookie },
    body: JSON.stringify({ article_id: captured.id }),
  });
  const token = (await share.json()).item.share_url.split("/").at(-1);
  const published = "/public/shares/" + token;
  assert.equal((await fetch(url + published)).status, 200);
  const record = {
    version: 1,
    title: "Saved title",
    url: "https://example.com/test",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    article: {
      title: "Saved article",
      updated_at: "2026-01-02T00:00:00.000Z",
      author: null,
      published_date: null,
      preview: false,
      html: "<p>Test snapshot</p><script>test</script>",
    },
  };
  assert.deepEqual(await (await post("/account/import", record, cookie)).json(), { created: true });
  assert.deepEqual(await (await post("/account/import", record, cookie)).json(), { created: false });
  const endpoint = `/account/export?account=${device.user.id}&epoch=${before.epoch}&format=ndjson`;
  assert.equal((await fetch(url + endpoint, { headers: other })).status, 403);
  assert.equal((await fetch(url + endpoint, { headers: phone })).status, 403);
  const exported = await fetch(url + endpoint, { headers: cookie });
  assert.match(exported.headers.get("content-disposition"), /attachment/);
  const text = await exported.text();
  const rows = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.url === record.url).article.html, "<p>Test snapshot</p>");
  assert.ok(!text.includes(token) && !text.includes(device.token));
  await read(cookie);
  await stop();
  await start("serve");
  assert.deepEqual(await info(), { ...before, setup_required: false });
  await read(cookie);
  const file = join(dir, "backup.sqlite");
  cli("backup", file);
  await stop();
  assert.throws(() => cli("restore", file), /already exists/);
  assert.throws(() => cli("backup", file), /already exists/);
  assert.deepEqual(readdirSync(cwd), []);
  env.DATA_DIR = join(dir, "streamed");
  const restoreInput = (input) => execFileSync(binary, [...prefix, "restore", "-"], {
    input, env, cwd, stdio: "pipe", encoding: "utf8",
  });
  assert.throws(() => restoreInput("not a database"));
  assert.deepEqual(readdirSync(env.DATA_DIR), []);
  assert.match(restoreInput(readFileSync(file)), /Restore verified/);
  assert.match(cli("doctor"), /integrity OK/);
  assert.ok(readdirSync(env.DATA_DIR).every(name => !name.includes(".tmp")));
  assert.throws(() => restoreInput(""), /already exists/);

  env.DATA_DIR = join(dir, "restored");
  await connect();
  cli("restore", file);
  await start();
  assert.match(cli("doctor"), /integrity OK/);
  assert.equal((await fetch(url + published)).status, 404);
  assert.equal((await fetch(url + "/auth/me", { headers: phone })).status, 401);
  const otherLibrary = await (
    await fetch(url + "/sync/manifest", { headers: await login(member) })
  ).json();
  assert.deepEqual(otherLibrary.items, []);
  const restored = await info();
  assert.equal(before.id, restored.id);
  assert.notEqual(before.epoch, restored.epoch);
  assert.equal((await fetch(url + "/auth/me", { headers: cookie })).status, 401);
  await read(await login());
  if (swiftClient) execFileSync(swiftClient, [origin], { stdio: "inherit" });
  const reset = cli("recover", credentials.email);
  credentials.password = "replacement password";
  assert.equal((await post("/auth/redeem", { ...credentials, code: reset })).status, 204);
  await read(await login());
  console.log(
    "Verified", nodePackage ? "npm package" : "executable",
    "reader, setup, invite, isolation, capture, publication, import, private export, restart, backup, clean restore, revocation and recovery",
  );
} finally {
  await stop();
  rmSync(dir, { recursive: true, force: true });
}
