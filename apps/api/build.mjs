import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { resolve, join, relative, sep } from "node:path";

process.chdir(import.meta.dirname);
const [major, minor] = process.versions.node.split(".").map(Number);
const [target, identity, ...extra] = process.argv.slice(2);
if (target === "--sign") {
  if (process.platform !== "darwin" || !identity?.startsWith("Developer ID Application: ") || extra.length)
    throw new Error('Use --sign "Developer ID Application: …" on macOS for a distribution build');
} else if (identity !== undefined || (target && target !== "--node")) {
  throw new Error("Use --node for the Node bundle or omit it to build an executable.");
}

const nodePackage = target === "--node";
if (!nodePackage && (major < 26 || (major === 26 && minor < 14) ||
  process.config.variables.single_executable_application === false))
  throw new Error(
    "The native executable needs an official Node 26.14+ build. Use npm start to run from source or npm run package:node to distribute it.",
  );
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
    target: "node24",
    outfile: main,
    banner: {
      js: (nodePackage ? "#!/usr/bin/env node\n" : "") +
        'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
    },
  });
  if (nodePackage) {
    // Match the depth of src/node/cli.ts so the same relative asset paths work.
    mkdirSync("dist/node", { recursive: true });
    renameSync(main, resolve("dist/node/cli.mjs"));
    console.log("Run the built server with node apps/api/dist/node/cli.mjs");
  } else buildExecutable(main);
} finally {
  rmSync(staging, { recursive: true, force: true });
}

function buildExecutable(main) {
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
        "schema.sql": resolve("schema.sql"),
        "restore.sql": resolve("restore.sql"),
      },
    }),
  );
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  if (process.platform === "darwin") {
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
}
