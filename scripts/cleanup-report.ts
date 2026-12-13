// Extracts real pages with and without article cleanup and reports what cleanup removed, so a
// rule is judged on sites it wasn't written for. The report quotes page text: keep it local.
//
//   npm run cleanup-report -- scripts/cleanup-sample.txt [--per-feed 2] [--out report.md]
//
// Each line of the list is a page URL or "feed URL" for the newest articles in an RSS or Atom feed.
import { readFileSync, writeFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import {
  ExtractionFailure,
  extractReadableSnapshot,
  type ExtractedSnapshot,
} from "../apps/api/src/extraction";

const USER_AGENT = "url-keep/1.0";
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, figcaption, blockquote, pre, td, th";
const BLOCKED = "blocked by the site";
// Flag a page when cleanup removes more than this share of its words.
const FLAG_SHARE = 0.15;

type Page = {
  url: string;
  lang: string;
  title?: string;
  before?: ExtractedSnapshot;
  after?: ExtractedSnapshot;
  problem?: string;
  // Gone from the article entirely.
  removed: string[];
  // Removed copies of a line the article still has once.
  repeats: string[];
  added: string[];
};

const args = process.argv.slice(2);
function option(name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const listFile = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--"));
if (!listFile) {
  console.error("Usage: npm run cleanup-report -- LIST [--per-feed N] [--out FILE]");
  process.exit(1);
}
const perFeed = Number(option("--per-feed") ?? 2);

async function fetchText(url: string) {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 401 || response.status === 403) throw new Error(`${BLOCKED} (HTTP ${response.status})`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return { text: await response.text(), url: response.url || url, type: response.headers.get("content-type") ?? "" };
}

function feedLinks(xml: string) {
  const decode = (value: string) =>
    value.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").trim();
  const rss = [...xml.matchAll(/<item\b[\s\S]*?<link>([\s\S]*?)<\/link>/g)].map((match) => decode(match[1]));
  if (rss.length) return rss;
  return [...xml.matchAll(/<entry\b[\s\S]*?<link\b[^>]*?href="([^"]+)"/g)].map((match) => decode(match[1]));
}

async function pageUrls(lines: string[]) {
  const urls: string[] = [];
  for (const line of lines) {
    const [first, second] = line.split(/\s+/);
    if (first !== "feed") {
      urls.push(first);
      continue;
    }
    try {
      const links = feedLinks((await fetchText(second)).text).filter((link) => /^https?:\/\//.test(link));
      urls.push(...links.slice(0, perFeed));
    } catch (error) {
      console.error(`Feed failed: ${second} (${(error as Error).message})`);
    }
  }
  return urls;
}

function blockTexts(html: string) {
  const { document } = parseHTML(`<html><body>${html}</body></html>`);
  return [...document.querySelectorAll(BLOCKS)]
    .filter((element) => !element.querySelector(BLOCKS))
    .map((element) => (element.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// What one side has that the other lacks, counting repeats.
function missing(from: string[], to: string[]) {
  const left = new Map<string, number>();
  for (const text of to) left.set(text, (left.get(text) ?? 0) + 1);
  return from.filter((text) => {
    const count = left.get(text) ?? 0;
    if (count) left.set(text, count - 1);
    return !count;
  });
}

// The snapshot, or why extraction refused the page.
function extract(html: string, url: string, cleanup: boolean): ExtractedSnapshot | string {
  try {
    return extractReadableSnapshot({ documentHtml: html, baseUrl: url, cleanup });
  } catch (error) {
    return error instanceof ExtractionFailure ? error.reason : (error as Error).message;
  }
}

async function examine(url: string): Promise<Page> {
  const page: Page = { url, lang: "?", removed: [], repeats: [], added: [] };
  try {
    const fetched = await fetchText(url);
    page.url = fetched.url;
    if (!fetched.type.includes("text/html")) throw new Error(`not a page (${fetched.type || "no type"})`);
    page.lang = parseHTML(fetched.text).document.documentElement.getAttribute("lang")?.slice(0, 2).toLowerCase() || "?";
    const before = extract(fetched.text, page.url, false);
    const after = extract(fetched.text, page.url, true);
    if (typeof before !== "string") page.before = before;
    if (typeof after === "string") page.problem = after;
    else page.after = after;
  } catch (error) {
    page.problem = (error as Error).message;
    return page;
  }
  page.title = page.after?.title ?? page.before?.title ?? undefined;
  if (page.problem === "access_denied") page.problem = `${BLOCKED} (a bot check or sign-in gate in place of the page)`;
  else if (page.before && !page.after) page.problem = `CLEANUP LOST THE ARTICLE (${page.problem})`;
  else if (page.problem) page.problem = `no article (${page.problem})`;
  if (page.before && page.after) {
    const before = blockTexts(page.before.contentHtml);
    const after = blockTexts(page.after.contentHtml);
    const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const kept = plain(after.join(" "));
    // A short line like "Share" can turn up in prose, so only longer lines count as repeats.
    const repeat = (text: string) => text.split(" ").length >= 4 && kept.includes(plain(text));
    for (const text of missing(before, after)) (repeat(text) ? page.repeats : page.removed).push(text);
    page.added = missing(after, before);
  }
  return page;
}

function photos(snapshot?: ExtractedSnapshot) {
  return snapshot ? (snapshot.contentHtml.match(/<img\b/g) ?? []).length : 0;
}

function dropShare(page: Page) {
  if (!page.before || !page.after) return 0;
  return Math.max(0, page.before.wordCount - page.after.wordCount) / Math.max(1, page.before.wordCount);
}

function flagged(page: Page) {
  return !!page.problem?.startsWith("CLEANUP LOST") || dropShare(page) > FLAG_SHARE || page.added.length > 3;
}

const short = (text: string) => (text.length > 110 ? `${text.slice(0, 107)}…` : text);

function report(pages: Page[]) {
  const read = pages.filter((page) => page.before && page.after);
  const lines = [
    "# Cleanup report",
    "",
    `${pages.length} pages · ${read.length} extracted both ways · ${pages.filter(flagged).length} to check · ` +
      `${pages.filter((page) => page.problem?.startsWith(BLOCKED)).length} ${BLOCKED} · ` +
      `${pages.filter((page) => page.problem && !page.problem.startsWith(BLOCKED) && !flagged(page)).length} not readable`,
    "",
    "## By language",
    "",
    "| Language | Pages | Words removed (median) | Photos before → after |",
    "|---|---|---|---|",
  ];
  const languages = [...new Set(read.map((page) => page.lang))].sort();
  for (const lang of languages) {
    const group = read.filter((page) => page.lang === lang);
    const shares = group.map(dropShare).sort((a, b) => a - b);
    const median = shares[Math.floor(shares.length / 2)];
    const sum = (side: "before" | "after") => group.reduce((total, page) => total + photos(page[side]), 0);
    lines.push(`| ${lang} | ${group.length} | ${(median * 100).toFixed(1)}% | ${sum("before")} → ${sum("after")} |`);
  }

  const counts = new Map<string, number>();
  for (const page of read) {
    for (const text of new Set(page.removed.map((value) => value.toLowerCase()))) {
      counts.set(text, (counts.get(text) ?? 0) + 1);
    }
  }
  lines.push("", "## Removed most often", "", "Lines removed on several pages are boilerplate if the rules are working.", "");
  for (const [text, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40)) {
    lines.push(`- ${count}× ${short(text)}`);
  }

  lines.push("", "## Pages", "");
  for (const page of [...pages].sort((a, b) => Number(flagged(b)) - Number(flagged(a)))) {
    lines.push(`### ${flagged(page) ? "CHECK · " : ""}${page.title ?? new URL(page.url).hostname} (${page.lang})`, page.url, "");
    if (page.problem) lines.push(`Problem: ${page.problem}`, "");
    if (page.before && page.after) {
      lines.push(
        `Words ${page.before.wordCount} → ${page.after.wordCount} (−${(dropShare(page) * 100).toFixed(1)}%) · ` +
          `photos ${photos(page.before)} → ${photos(page.after)} · repeats removed: ${page.repeats.length} · ` +
          `preview: ${page.after.preview ? "yes" : "no"}`,
        "",
      );
      for (const text of page.removed) lines.push(`- removed: ${short(text)}`);
      for (const text of page.added) lines.push(`- added: ${short(text)}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

async function main(list: string) {
  const entries = readFileSync(list, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const urls = [...new Set(await pageUrls(entries))];
  const pages: Page[] = [];
  for (let index = 0; index < urls.length; index += 4) {
    pages.push(...(await Promise.all(urls.slice(index, index + 4).map(examine))));
    console.error(`${pages.length} of ${urls.length} pages`);
  }
  const output = report(pages);
  const out = option("--out");
  if (out) writeFileSync(out, output);
  else console.log(output);
}

void main(listFile);
