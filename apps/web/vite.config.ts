import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  server: {
    // Keep the API's local library outside Vite's file-serving roots.
    fs: {
      allow: [".", "../../packages", "../../node_modules"].map(path => resolve(import.meta.dirname, path)),
    },
  },
  plugins: [
    react(),
    {
      name: "offline-shell",
      apply: "build",
      enforce: "post",
      generateBundle(_, bundle) {
        const publicDir = resolve(import.meta.dirname, "public");
        const hash = createHash("sha256");
        const files: string[] = [];
        for (const file of Object.values(bundle)) {
          if (!/\.(html|js|css)$/.test(file.fileName)) continue;
          files.push("/" + file.fileName);
          hash.update(file.fileName).update(file.type === "chunk" ? file.code : file.source);
        }
        for (const file of readdirSync(publicDir, { recursive: true, encoding: "utf8" })) {
          if (!/\.(svg|png|json|js)$/.test(file)) continue;
          files.push("/" + file.replaceAll("\\", "/"));
          hash.update(file).update(readFileSync(resolve(publicDir, file)));
        }
        const worker = readFileSync(resolve(import.meta.dirname, "src/sw.js"), "utf8");
        const version = hash.update(worker).digest("hex").slice(0, 16);
        this.emitFile({
          type: "asset",
          fileName: "sw.js",
          source: `const VERSION = "${version}";\nconst FILES = ${JSON.stringify(files)};\n${worker}`,
        });
      },
    },
  ],
});
