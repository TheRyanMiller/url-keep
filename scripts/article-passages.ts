// Offline check against the multilingual passage annotations in Trafilatura.
// Never fetch the URLs or print article text. Keep the split stable across runs.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { decodeArticleSource, extractReadableSnapshot, ExtractionFailure } from "../apps/api/src/extraction";

const [directory, split = "all"] = process.argv.slice(2);
if (!directory || !["development", "validation", "all"].includes(split)) {
  throw new Error("Usage: npm run benchmark:passages -- TESTS_DIRECTORY [development|validation|all]");
}
type Entry = { lang: string; file: string; with: string[]; without: string[] };
const truth: Record<string, Entry> = JSON.parse(readFileSync(join(directory, "evaldata.json"), "utf8"));
const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();
const pages = [];
let matched = 0, missed = 0, unwanted = 0, excluded = 0;

for (const [url, entry] of Object.entries(truth)) {
  const key = createHash("sha256").update(url).digest();
  const group = key[0] < 128 ? "development" : "validation";
  if (split !== "all" && split !== group) continue;
  if (basename(entry.file) !== entry.file) throw new Error("Expected a cache filename");
  let bytes = readFileSync(join(directory, "cache", entry.file));
  if (entry.file.endsWith(".gz")) bytes = gunzipSync(bytes);
  // Some challenge cases are keyed by filename rather than by URL.
  const baseUrl = /^https?:/.test(url) ? url : "https://example.test/" + entry.file;
  let text = "", error: string | undefined, preview: boolean | undefined;
  try {
    const article = extractReadableSnapshot({ baseUrl, documentHtml: decodeArticleSource(bytes, "text/html") });
    text = normalize(article.textContent);
    preview = article.preview;
  } catch (caught) {
    if (!(caught instanceof ExtractionFailure)) throw caught;
    error = caught.reason;
  }
  // An unreadable page counts as missing all its expected passages.
  const missing = entry.with.flatMap((s, i) => text.includes(normalize(s)) ? [] : [i]);
  const extra = entry.without.flatMap((s, i) => text.includes(normalize(s)) ? [i] : []);
  matched += entry.with.length - missing.length;
  missed += missing.length;
  unwanted += extra.length;
  excluded += entry.without.length - extra.length;
  pages.push({ file: entry.file, language: entry.lang, group, error, preview, missing, extra });
}

if (!pages.length) throw new Error("No pages in this split");
const summary = {
  split, count: pages.length, readable: pages.filter(p => !p.error).length,
  languages: new Set(pages.map(p => p.language)).size, matched, missed, unwanted, excluded,
  precision: matched / (matched + unwanted || 1),
  recall: matched / (matched + missed || 1),
  f1: 2 * matched / (2 * matched + missed + unwanted || 1),
};
console.error(summary);
console.log(JSON.stringify({ summary, pages }, null, 2));
