import { getAsset, getAssetKeys, isSea } from "node:sea";
import { readdirSync, readFileSync } from "node:fs";

// Tests and the development server read SQL from source. The distributed
// executable always reads its own assets, regardless of the working directory.
const base = new URL("../../", import.meta.url);
export function migrations() {
  const names = isSea()
    ? getAssetKeys()
        .filter((key) => key.startsWith("migrations/"))
        .map((key) => key.slice("migrations/".length))
    : readdirSync(new URL("migrations/", base));
  return names.filter((name) => name.endsWith(".sql")).sort();
}

export function sql(name: string) {
  return isSea() ? getAsset(name, "utf8") : readFileSync(new URL(name, base), "utf8");
}

export function readerAssets() {
  // Vite serves the reader during development.
  if (!isSea()) return null;
  const keys = new Set(getAssetKeys());
  if (!keys.has("web/index.html")) throw new Error("Missing web reader");
  return (path: string) => (keys.has("web/" + path) ? new Uint8Array(getAsset("web/" + path)) : null);
}
