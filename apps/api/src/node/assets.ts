import { getAsset, getAssetKeys, isSea } from "node:sea";
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Both source and npm installs resolve files relative to the program, never cwd.
const base = new URL("../../", import.meta.url);
export function sql(name: "schema.sql" | "restore.sql") {
  return isSea() ? getAsset(name, "utf8") : readFileSync(new URL(name, base), "utf8");
}

export function readerAssets() {
  if (!isSea()) {
    // Index the built reader once. A request path is only ever a map key.
    const root = fileURLToPath(new URL("../web/dist/", base));
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = resolve(entry.parentPath, entry.name);
      files.set(relative(root, file).split(sep).join("/"), readFileSync(file));
    }
    if (!files.has("index.html")) throw new Error("Missing web reader. Run npm start.");
    return (path: string) => files.get(path) ?? null;
  }
  const keys = new Set(getAssetKeys());
  if (!keys.has("web/index.html")) throw new Error("Missing web reader");
  return (path: string) => (keys.has("web/" + path) ? new Uint8Array(getAsset("web/" + path)) : null);
}
