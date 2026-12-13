import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { resolve, join, relative, sep } from "node:path";

process.chdir(import.meta.dirname);
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 26 || (major === 26 && minor < 14))
  throw new Error("Use Node 26.14 or newer to build URL Keep.");
if (!readdirSync("../web/dist").includes("index.html")) throw new Error("Build the web reader first.");
mkdirSync("dist", { recursive: true });
const staging = mkdtempSync(resolve("dist/build-"));
const filename = process.platform === "win32" ? "url-keep.exe" : "url-keep";
const output = join(staging, filename);
function assets(root, prefix) {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = resolve(e.parentPath, e.name);
        return [prefix + "/" + relative(root, path).split(sep).join("/"), path];
      }),
  );
}
try {
  const main = join(staging, "main.mjs");
  await build({
    absWorkingDir: import.meta.dirname,
    entryPoints: ["src/node/cli.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node26",
    outfile: main,
    banner: {
      js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
    },
  });
  const config = join(staging, "sea.json");
  writeFileSync(
    config,
    JSON.stringify({
      main,
      output,
      mainFormat: "module",
      execArgvExtension: "none",
      disableExperimentalSEAWarning: true,
      assets: {
        ...assets("../web/dist", "web"),
        ...assets("migrations", "migrations"),
        "restore.sql": resolve("restore.sql"),
      },
    }),
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  if (process.platform === "darwin") {
    const identity = process.argv[3];
    if (
      process.argv.length > 2 &&
      (process.argv[2] !== "--sign" ||
        !identity?.startsWith("Developer ID Application: ") ||
        process.argv.length !== 4)
    )
      throw new Error('Use --sign "Developer ID Application: …" for a distribution build');
    execFileSync(
      "codesign",
      [
        "--force",
        "--sign",
        identity ?? "-",
        "--identifier",
        "com.url-keep.server",
        "--options",
        "runtime",
        "--entitlements",
        resolve("macos.plist"),
        identity ? "--timestamp" : "--timestamp=none",
        output,
      ],
      { stdio: "inherit" },
    );
    execFileSync("codesign", ["--verify", "--strict", output], { stdio: "inherit" });
  }
  renameSync(output, resolve("dist", filename));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
