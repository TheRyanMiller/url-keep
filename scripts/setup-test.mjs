// Exercise the documented source and live-development entry points with a fresh home.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, webkit } from "playwright";

async function test(browser, dev) {
  const dir = mkdtempSync(join(tmpdir(), "url keep setup "));
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(done => probe.close(done));
  const origin = "http://localhost:" + port;
  const env = {
    HOME: dir, USERPROFILE: dir, SystemRoot: process.env.SystemRoot, PATH: process.env.PATH,
    TEMP: dir, TMP: dir, PORT: String(port),
    ...(dev && { DATA_DIR: join(dir, "development") }),
  };
  const args = [dev ? "scripts/dev.mjs" : "scripts/start.mjs"];
  const cli = (...cmd) => execFileSync(process.execPath, [...args, ...cmd], {
    env, encoding: "utf8", stdio: "pipe",
  }).trim();
  // Exercise watch mode too. Windows cannot signal the watcher to stop its child.
  const launch = dev && process.platform !== "win32" ? ["--watch", ...args] : args;
  const server = spawn(process.execPath, launch, { env, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  server.stdout.on("data", data => { output += data; });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const requests = [];
  page.on("request", req => requests.push(req.url()));
  try {
    // The setup command follows the address and can arrive in a separate stdout chunk.
    const setupCommand = dev ? "npm run dev:setup" : "npm start -- setup";
    for (let i = 0; i < 600 && !output.includes(setupCommand); i++) {
      if (server.exitCode !== null || server.signalCode) throw new Error("Server exited");
      await delay(100);
    }
    assert.ok(output.includes("URL Keep ready at " + origin), "Missing startup address");
    assert.ok(output.includes(setupCommand), "Missing setup command");
    assert.doesNotMatch(output, /uk_[a-f0-9]{64}/);
    assert.equal(existsSync(join(dir, ".url-keep", "keep.sqlite")), !dev);
    const info = await (await fetch(origin + "/api/instance")).json();
    assert.equal(info.setup_required, true);
    assert.equal(info.capabilities.public_sharing, false);
    assert.equal(info.capabilities.narration, false);

    const link = cli("setup", "--link");
    const code = dev ? cli("setup") : null; // Deliberately invalidate one link.
    await page.goto(link);
    const form = page.locator("form");
    await form.getByRole("heading", { name: "create owner account" }).waitFor();
    await page.waitForURL(origin + "/login");
    assert.equal(await form.locator("input").count(), 2);
    await form.locator('[name="email"]').fill("owner@example.test");
    await form.locator('[name="password"]').fill("private test account");
    const create = form.getByRole("button", { name: "create account" });
    await create.click();
    if (code) {
      await form.getByText(/latest setup link/).waitFor();
      await form.getByText("Get a setup code").click();
      await form.getByText("npm run dev:setup", { exact: true }).waitFor();
      await form.getByRole("button", { name: "Copy Development setup command" }).waitFor();
      await form.getByLabel("Setup code", { exact: true }).fill(code);
      await create.click();
    }
    await page.getByText("nothing saved yet").waitFor();
    assert.equal((await (await fetch(origin + "/api/instance")).json()).setup_required, false);
    assert.ok(!requests.some(url => url.includes("uk_")));
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("uk_")), false);
    assert.throws(() => cli("setup"), /Already initialized/);
    await page.reload();
    await page.getByText("nothing saved yet").waitFor();
    await page.getByRole("link", { name: "Import library" }).click();
    await page.locator("#transfer:focus").getByRole("button", { name: /Import library/ }).waitFor();
    assert.deepEqual(errors, []);
    assert.equal(output.split("URL Keep ready").length, 2, "Unexpected server restart");
    console.log("Verified", dev ? "development and replaced-code fallback" : "source startup and private link");
  } finally {
    await page.close();
    if (server.exitCode === null && !server.signalCode) {
      const exit = once(server, "exit");
      server.kill();
      await exit;
    }
    rmSync(dir, { force: true, recursive: true });
  }
}

const browser = await (process.argv.includes("--webkit") ? webkit : chromium).launch();
try {
  await test(browser, false);
  await test(browser, true);
} finally {
  await browser.close();
}
