import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pkg from "../package.json" with { type: "json" };

// Without a release URL the formula installs directly from the local archives.
const base = process.argv[2]
  ? new URL(process.argv[2].replace(/\/?$/, "/"))
  : pathToFileURL(resolve("dist") + "/");
if (
  (process.argv[2] && base.protocol !== "https:") ||
  base.username ||
  base.password ||
  base.search ||
  base.hash ||
  /["#\\]/.test(base.href)
)
  throw new Error("Pass the HTTPS directory that contains the release archives.");

const platforms = [];
for (const [os, system] of [
  ["darwin", "macos"],
  ["linux", "linux"],
]) {
  const variants = [];
  for (const [arch, chip] of [
    ["arm64", "arm"],
    ["x64", "intel"],
  ]) {
    const name = `url-keep-${pkg.version}-${os}-${arch}.tar.gz`;
    const path = resolve("dist", name);
    if (!existsSync(path)) continue;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const digest = hash.digest("hex");
    if (readFileSync(path + ".sha256", "utf8").trim() !== digest + "  " + name)
      throw new Error("Checksum mismatch for " + name);
    variants.push(`    on_${chip} do
      url "${new URL(name, base).href}"
      sha256 "${digest}"
    end`);
  }
  if (variants.length)
    platforms.push(`  on_${system} do
${variants.join("\n")}
  end`);
}
if (!platforms.length) throw new Error("Package at least one Mac or Linux executable first");
mkdirSync("dist/Formula", { recursive: true });
writeFileSync(
  "dist/Formula/url-keep.rb",
  `class UrlKeep < Formula
  desc "Save articles to a private reading list"
  homepage "${base.href}"
  version "${pkg.version}"

${platforms.join("\n\n")}

  def install
    bin.install "url-keep"
  end

  test do
    assert_equal "URL Keep #{version}", shell_output("#{bin}/url-keep version").strip
  end
end
`,
);
