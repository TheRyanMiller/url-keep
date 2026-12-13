import { build } from "esbuild";
import pkg from "../../package.json" with { type: "json" };
import { cpSync, readFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname);
const outdir = resolve(root, "dist");
const assetsDir = resolve(root, "../web/public");

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

await Promise.all([
  // Popup
  build({
    entryPoints: [resolve(root, "src/popup.ts")],
    bundle: true,
    format: "esm",
    outfile: resolve(outdir, "popup.js"),
  }),
  build({
    entryPoints: [resolve(root, "src/background.ts")],
    bundle: true,
    format: "esm",
    outfile: resolve(outdir, "background.js"),
  }),
]);

const capture = readFileSync(resolve(root, "../../packages/shared/Capture.js"), "utf8");
writeFileSync(
  resolve(outdir, "capture.js"),
  `(() => {
${capture}
return ExtensionPreprocessingJS.capture();
})();`,
);

cpSync(resolve(root, "src/popup.html"), resolve(outdir, "popup.html"));
cpSync(resolve(root, "src/styles.css"), resolve(outdir, "styles.css"));
cpSync(resolve(assetsDir, "url-keep-logo.svg"), resolve(outdir, "url-keep-logo.svg"));
const icons = {};
for (const size of [16, 32, 48, 128]) {
  const file = `icon-${size}.png`;
  cpSync(resolve(assetsDir, "icons", file), resolve(outdir, file));
  icons[size] = file;
}

writeFileSync(
  resolve(outdir, "manifest.json"),
  JSON.stringify(
    {
      manifest_version: 3,
      name: "URL Keep",
      version: pkg.version,
      description: "Save links and loaded pages to your URL Keep server.",
      permissions: ["activeTab", "scripting", "storage"],
      optional_host_permissions: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
      background: {
        service_worker: "background.js",
        type: "module",
      },
      action: {
        default_title: "URL Keep",
        default_popup: "popup.html",
        default_icon: icons,
      },
      icons,
    },
    null,
    2,
  ),
);
