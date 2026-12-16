// Offline comparison against Scrapinghub's article-extraction-benchmark.
// Use their case-sensitive four-token overlap. Keep article text out of the report.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { extractReadableSnapshot, ExtractionFailure } from "../apps/api/src/extraction";

const [directory, previous] = process.argv.slice(2);
if (!directory) throw new Error("Usage: npm run benchmark -- DATA_DIRECTORY [previous.json]");
const truth: Record<string, { articleBody: string; url: string }> =
  JSON.parse(readFileSync(join(directory, "ground-truth.json"), "utf8"));

function phrases(text: string) {
  const tokens = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return tokens.slice(0, Math.max(1, tokens.length - 3)).map((_, i) => tokens.slice(i, i + 4).join(" "));
}

function measure(key: string) {
  const { url, articleBody } = truth[key];
  const documentHtml = gunzipSync(readFileSync(join(directory, "html", key + ".html.gz"))).toString();
  let article;
  try {
    article = extractReadableSnapshot({ baseUrl: url, documentHtml });
  } catch (error) {
    if (!(error instanceof ExtractionFailure)) throw error;
    return { url, error: error.reason, precision: null, recall: 0 };
  }
  const expected = phrases(articleBody);
  const found = phrases(article.textContent);
  const remaining = new Map<string, number>();
  for (const phrase of expected) remaining.set(phrase, (remaining.get(phrase) ?? 0) + 1);
  let matches = 0;
  for (const phrase of found) {
    const count = remaining.get(phrase);
    if (!count) continue;
    matches++;
    remaining.set(phrase, count - 1);
  }
  return {
    url, precision: found.length ? matches / found.length : null, recall: matches / expected.length,
    words: article.wordCount, preview: article.preview,
    hash: createHash("sha256").update(article.contentHtml).digest("hex"),
  };
}

const pages = Object.fromEntries(Object.keys(truth).map(key => [key, measure(key)]));
const rows = Object.values(pages);
const precision = rows.reduce((n, r) => n + (r.precision ?? 0), 0) / rows.filter(r => r.precision !== null).length;
const recall = rows.reduce((n, r) => n + r.recall, 0) / rows.length;
const f1 = 2 * precision * recall / (precision + recall);
console.error(rows.length, "pages", { precision, recall, f1 });
if (previous) {
  const old = JSON.parse(readFileSync(previous, "utf8")).pages;
  for (const key of new Set([...Object.keys(old), ...Object.keys(pages)])) {
    if (JSON.stringify(old[key]) !== JSON.stringify(pages[key])) console.error("Changed", old[key], pages[key]);
  }
}
console.log(JSON.stringify({ precision, recall, f1, pages }, null, 2));
