import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const extensionRoot = resolve(import.meta.dirname, "..");

function buildManifest() {
  execFileSync(process.execPath, ["build.mjs"], {
    cwd: extensionRoot,
    stdio: "pipe",
  });
  return JSON.parse(readFileSync(resolve(extensionRoot, "dist/manifest.json"), "utf8")) as {
    optional_host_permissions: string[];
    host_permissions?: string[];
    background?: { service_worker: string };
  };
}

describe("generated extension manifest", () => {
  it("requests only optional host access and bundles capture", () => {
    const manifest = buildManifest();
    const captureBundle = readFileSync(resolve(extensionRoot, "dist/capture.js"), "utf8");
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toEqual([
      "https://*/*",
      "http://localhost/*",
      "http://127.0.0.1/*",
    ]);
    expect(manifest.background?.service_worker).toBe("background.js");
    expect(captureBundle).toContain("outerHTML");
    expect(captureBundle).not.toContain("Readability");
  });
});
