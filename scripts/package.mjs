import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  renameSync,
  readFileSync,
  readdirSync,
  createReadStream,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import pkg from "../package.json" with { type: "json" };

const windows = process.platform === "win32";
const filename = windows ? "url-keep.exe" : "url-keep";
const binary = resolve("apps/api/dist", filename);
const chrome = process.argv[2] === "--chrome";
const nodePackage = process.argv[2] === "--node";
const suffix = windows ? ".zip" : ".tar.gz";
const name = nodePackage
  ? `${pkg.name}-${pkg.version}.tgz`
  : chrome
    ? `url-keep-${pkg.version}-chrome.zip`
    : `url-keep-${pkg.version}-${process.platform}-${process.arch}${suffix}`;
mkdirSync("dist", { recursive: true });
const staging = mkdtempSync(resolve("dist/build-"));
const archive = join(staging, name);

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

try {
  if (nodePackage) {
    // The package:node script built everything explicitly, even with lifecycle hooks disabled.
    const packed = execFileSync(
      process.execPath,
      [process.env.npm_execpath, "pack", "--ignore-scripts", "--pack-destination", staging, "--json"],
      { encoding: "utf8" },
    );
    const files = new Set(JSON.parse(packed)[0].files.map(file => file.path.replaceAll("\\", "/")));
    const required = [
      pkg.bin["url-keep"],
      "apps/api/schema.sql",
      "apps/api/restore.sql",
      "apps/web/dist/index.html",
      "apps/web/dist/sw.js",
    ];
    if (required.some(file => !files.has(file))) throw new Error("Incomplete Node package");
  } else if (chrome) {
    const cwd = resolve("apps/extension/dist");
    const files = readdirSync(cwd).sort();
    const manifest = JSON.parse(readFileSync(join(cwd, "manifest.json"), "utf8"));
    if (
      manifest.version !== pkg.version ||
      manifest.manifest_version !== 3 ||
      ![manifest.action.default_popup, manifest.background.service_worker, "capture.js"].every((file) =>
        files.includes(file),
      ) ||
      !files.every((file) => /^[a-z0-9-]+\.(svg|png|html|js|css)$/.test(file) || file === "manifest.json")
    )
      throw new Error("Check the built extension before packaging");
    execFileSync("zip", ["-Xq", archive, ...files], { cwd });
  } else if (windows) {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Compress-Archive -LiteralPath $env:BINARY -DestinationPath $env:ARCHIVE -Force",
      ],
      { env: { ...process.env, BINARY: binary, ARCHIVE: archive } },
    );
  } else {
    execFileSync("tar", ["-czf", archive, "-C", "apps/api/dist", filename], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
  }

  if (chrome) {
    execFileSync("unzip", ["-q", archive, "-d", staging]);
    for (const file of readdirSync("apps/extension/dist")) {
      if ((await sha256(join(staging, file))) !== (await sha256(join("apps/extension/dist", file))))
        throw new Error("Extension verification failed");
    }
  } else if (!nodePackage) {
    execFileSync("tar", ["-xf", archive, "-C", staging]);
    const extracted = join(staging, filename);
    if (
      (await sha256(extracted)) !== (await sha256(binary)) ||
      execFileSync(extracted, ["version"], { encoding: "utf8" }).trim() !== "URL Keep " + pkg.version
    )
      throw new Error("Archive verification failed");
    if (process.platform === "darwin") {
      execFileSync("codesign", ["--verify", "--strict", extracted]);
      const zip = join(staging, "notary.zip");
      execFileSync("zip", ["-Xq", zip, filename], { cwd: staging });
      execFileSync("ditto", ["-x", "-k", zip, join(staging, "check")]);
      if ((await sha256(join(staging, "check", filename))) !== (await sha256(binary)))
        throw new Error("Notarization archive verification failed");
      mkdirSync("dist/notary", { recursive: true });
      renameSync(zip, resolve("dist/notary", name.replace(".tar.gz", ".zip")));
    }
  }
  writeFileSync(archive + ".sha256", (await sha256(archive)) + "  " + name + "\n");
  const destination = resolve("dist", name);
  renameSync(archive, destination);
  renameSync(archive + ".sha256", destination + ".sha256");
  console.log("Verified", destination);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
