import { createHmac } from "node:crypto";
import { publicHost } from "./network";
import { Readability } from "@mozilla/readability";
import {
  type ArticleFailureCode,
  ARTICLE_AUTHOR_MAX_CHARS,
  ARTICLE_CONTENT_MAX_BYTES,
  ARTICLE_PUBLISHED_DATE_MAX_CHARS,
  ARTICLE_SITE_NAME_MAX_CHARS,
  ARTICLE_TITLE_MAX_CHARS,
  CAPTURE_REQUEST_MAX_BYTES,
  toHackmdMarkdownUrl,
} from "@url-keep/shared";
import { parseHTML } from "linkedom";
import { extractMarkdownTitle, renderMarkdownToHtml } from "./markdown";
import { appendFootnotes, collectFootnotes, readingText } from "./footnotes";
import { sanitizeClientHtml } from "./sanitize";
import { isPreviewCopy, readAccessMarkers, type AccessMarkers } from "./completeness";
import { cleanArticleHtml, preparePage } from "./article-cleanup";
import { makeId, nowIso } from "./utils";
import type { Store } from "./store";
import type { ArticleContentRecord, BookmarkRecord } from "./types";

const ARTICLE_FETCH_TIMEOUT_MS = 10_000;
const ARTICLE_BODY_LIMIT_BYTES = CAPTURE_REQUEST_MAX_BYTES;
const MAX_EXTERNAL_FETCHES = 4;
const MAX_REDIRECTS = 2;
const SCOPED_ARTICLE_MIN_TEXT_CHARS = 500;
const USER_AGENT = "url-keep/1.0";
const NON_BODY_ROOT_TAGS = new Set([
  "BASE",
  "HEAD",
  "BODY",
  "LINK",
  "META",
  "NOSCRIPT",
  "SCRIPT",
  "STYLE",
  "TITLE",
]);

type RunBookmarkExtractionOptions = {
  store: Store;
  bookmark: BookmarkRecord;
  force?: boolean;
  fetchImpl?: typeof fetch;
};

type ExtractionMetadata = {
  author: string | null;
  imageUrls: string[];
  publishedDate: string | null;
  siteName: string | null;
  access: AccessMarkers;
  // Runs a script but carries none of the marks of a published page.
  gate: boolean;
};

// Any of these says a document is a published page. A bot check or sign-in gate that stands
// in for the page has none of them: only a script and a line or two of instructions. Sites
// that refuse with a 401 or 403 status are caught before extraction.
const PAGE_MARKS = [
  'meta[property^="og:"]',
  'meta[name^="twitter:"]',
  'meta[property^="article:"]',
  'meta[name="description"]',
  'link[rel~="canonical"]',
  'script[type="application/ld+json"]',
  "h1",
  "article",
  "main",
  "time",
].join(", ");
const GATE_MAX_WORDS = 100;

export class ExtractionFailure extends Error {
  constructor(
    readonly reason: ArticleFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ExtractionFailure";
  }
}

function cleanOptionalText(
  value: string | null | undefined,
  maxChars = Number.POSITIVE_INFINITY,
): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, maxChars) : null;
}

function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, " ");
}

export function countWords(value: string): number {
  const trimmed = value.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function firstMetaContent(document: Document, selectors: string[]): string | null {
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    const value = cleanOptionalText(element?.getAttribute("content") ?? null);
    if (value) {
      return value;
    }
  }
  return null;
}

function readPublishedDate(document: Document): string | null {
  return (
    firstMetaContent(document, [
      'meta[property="article:published_time"]',
      'meta[name="article:published_time"]',
      'meta[property="og:published_time"]',
      'meta[name="pubdate"]',
      'meta[name="publish-date"]',
      'meta[name="date"]',
    ]) ?? cleanOptionalText(document.querySelector("time[datetime]")?.getAttribute("datetime") ?? null)
  );
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readJsonLdImageValue(value: unknown): string | null {
  if (typeof value === "string") {
    return cleanOptionalText(value);
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const image = readJsonLdImageValue(item);
      if (image) return image;
    }
    return null;
  }

  if (!isJsonObject(value)) {
    return null;
  }

  return cleanOptionalText(
    typeof value.url === "string"
      ? value.url
      : typeof value.contentUrl === "string"
        ? value.contentUrl
        : null,
  );
}

function readJsonLdArticleImage(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const image = readJsonLdArticleImage(item);
      if (image) return image;
    }
    return null;
  }

  if (!isJsonObject(value)) {
    return null;
  }

  const rawTypes = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
  const isArticle = rawTypes.some(
    (type) => typeof type === "string" && (type === "BlogPosting" || type.endsWith("Article")),
  );

  if (isArticle) {
    const image = readJsonLdImageValue(value.image ?? value.thumbnailUrl);
    if (image) return image;
  }

  return readJsonLdArticleImage(value["@graph"]);
}

function readJsonLdImage(document: Document): string | null {
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const image = readJsonLdArticleImage(JSON.parse(script.textContent ?? ""));
      if (image) return image;
    } catch {
      // Ignore malformed publisher metadata and continue to the next block.
    }
  }
  return null;
}

function readExtractionImageUrls(document: Document): string[] {
  const selectors = [
    'meta[property="og:image:secure_url"]',
    'meta[property="og:image"]',
    'meta[name="og:image"]',
    'meta[name="twitter:image"]',
    'meta[property="twitter:image"]',
  ];
  const candidates = selectors.flatMap((selector) => {
    const value = firstMetaContent(document, [selector]);
    return value ? [value] : [];
  });
  const jsonLdImage = readJsonLdImage(document);
  if (jsonLdImage) candidates.push(jsonLdImage);
  return candidates;
}

function readExtractionMetadata(document: Document): ExtractionMetadata {
  return {
    author: firstMetaContent(document, [
      'meta[name="author"]',
      'meta[property="author"]',
      'meta[name="parsely-author"]',
    ]),
    imageUrls: readExtractionImageUrls(document),
    publishedDate: readPublishedDate(document),
    siteName: firstMetaContent(document, [
      'meta[property="og:site_name"]',
      'meta[name="application-name"]',
    ]),
    access: readAccessMarkers(document),
    gate:
      !document.querySelector(PAGE_MARKS) &&
      !!document.querySelector('script:not([type="application/ld+json"])'),
  };
}

// Prefer an unambiguous semantic article boundary over scoring the entire page shell.
// Ambiguous and short documents keep the existing whole-document Readability path.
export function scopeDocumentToSingleArticle(document: Document): boolean {
  const candidates = [...document.querySelectorAll("article")].filter(
    (article) =>
      article.querySelector("h1") &&
      (article.textContent?.replace(/\s+/g, " ").trim().length ?? 0) >= SCOPED_ARTICLE_MIN_TEXT_CHARS,
  );

  if (candidates.length !== 1 || !document.body) {
    return false;
  }

  document.body.replaceChildren(candidates[0].cloneNode(true));
  return true;
}

function shouldMoveTopLevelNodeToBody(node: ChildNode): boolean {
  if (node.nodeType === 1) {
    return !NON_BODY_ROOT_TAGS.has((node as Element).tagName);
  }

  if (node.nodeType === 3) {
    return Boolean(node.textContent?.trim());
  }

  return false;
}

// Some pages parse with content attached directly under <html> instead of <body>.
// Hoist those stray nodes so Readability sees a sane ancestor chain.
function normalizeDocumentForReadability(document: Document) {
  const { documentElement, body } = document;
  if (!documentElement || !body) return;
  for (const node of [...documentElement.childNodes]) {
    if (shouldMoveTopLevelNodeToBody(node)) body.appendChild(node);
  }
}

function parseReadableDocument(html: string, cleanup: boolean, base: URL): {
  notes: ReturnType<typeof collectFootnotes>;
  metadata: ExtractionMetadata;
  readable: ReturnType<Readability["parse"]>;
} {
  let document: Document;

  try {
    ({ document } = parseHTML(html));
    normalizeDocumentForReadability(document);
  } catch {
    throw new ExtractionFailure("parse_error", "HTML parse failed");
  }

  const metadata = readExtractionMetadata(document);
  if (cleanup) preparePage(document);
  const notes = cleanup ? collectFootnotes(document, base) : new Map();
  scopeDocumentToSingleArticle(document);

  try {
    const readable = new Readability(document).parse();
    return { metadata, readable, notes };
  } catch {
    throw new ExtractionFailure("readability_error", "Readability parse failed");
  }
}

export type ExtractedSnapshot = {
  contentHtml: string;
  textContent: string;
  wordCount: number;
  title: string | null;
  author: string | null;
  imageUrl: string | null;
  publishedDate: string | null;
  siteName: string | null;
  // Only what a paywall or sign-up wall showed.
  preview: boolean;
};

function validateBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ExtractionFailure("invalid_base_url", "Capture base URL is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ExtractionFailure("invalid_base_url", "Capture base URL must use HTTP(S)");
  }
  return url;
}

function resolveArticleUrls(html: string, baseUrl: URL): string {
  const { document } = parseHTML("<html><body></body></html>");
  const container = document.createElement("div");
  container.innerHTML = html;

  for (const link of container.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    if (!href) continue;
    try {
      link.setAttribute("href", new URL(href, baseUrl).toString());
    } catch {
      link.removeAttribute("href");
    }
  }

  for (const image of container.querySelectorAll("img[src]")) {
    const src = image.getAttribute("src");
    if (!src) continue;
    try {
      const resolved = new URL(src, baseUrl);
      if (resolved.protocol !== "https:") throw new Error("image URL must use HTTPS");
      image.setAttribute("src", resolved.toString());
    } catch {
      image.removeAttribute("src");
    }
  }

  return container.innerHTML;
}

function resolveHttpsImageUrl(values: string[], baseUrl: URL): string | null {
  for (const value of values) {
    try {
      const resolved = new URL(value, baseUrl);
      if (resolved.protocol === "https:") return resolved.toString();
    } catch {
      // Continue through the publisher's lower-priority metadata candidates.
    }
  }
  return null;
}

export function extractReadableSnapshot(input: {
  documentHtml: string;
  baseUrl: string;
  // Off only for the cleanup report, which compares the article with and without it.
  cleanup?: boolean;
}): ExtractedSnapshot {
  const baseUrl = validateBaseUrl(input.baseUrl);
  const cleanup = input.cleanup ?? true;
  const { metadata, readable, notes } = parseReadableDocument(input.documentHtml, cleanup, baseUrl);
  const textContent = cleanOptionalText(readable?.textContent) ?? "";

  if (metadata.gate && countWords(textContent) < GATE_MAX_WORDS) {
    throw new ExtractionFailure("access_denied", "The site answered with a gate instead of the page");
  }
  if (!readable?.content || textContent.length < 100) {
    throw new ExtractionFailure("no_readable_content", "No readable article content was found");
  }

  const title = cleanOptionalText(readable.title, ARTICLE_TITLE_MAX_CHARS);
  const author =
    cleanOptionalText(readable.byline, ARTICLE_AUTHOR_MAX_CHARS) ??
    cleanOptionalText(metadata.author, ARTICLE_AUTHOR_MAX_CHARS);
  // Only the extracted body determines completeness, never appended notes.
  const fullText = textContent.replace(/\s+/g, " ");
  const preview = isPreviewCopy({ text: fullText, words: countWords(fullText), markers: metadata.access });
  const resolved = resolveArticleUrls(appendFootnotes(readable.content, notes, preview), baseUrl);
  const contentHtml = sanitizeClientHtml(
    cleanup ? cleanArticleHtml(resolved, { title, author }) : resolved,
  );
  const sanitizedText = readingText(contentHtml).trim();
  if (sanitizedText.length < 100) {
    throw new ExtractionFailure("no_readable_content", "Sanitized article content was empty");
  }

  const storedBytes = utf8ByteLength(contentHtml);
  if (storedBytes > ARTICLE_CONTENT_MAX_BYTES) {
    throw new ExtractionFailure(
      "stored_content_too_large",
      "Sanitized article exceeds the storage limit",
    );
  }

  return {
    contentHtml,
    textContent: sanitizedText,
    wordCount: countWords(sanitizedText),
    preview,
    title,
    author,
    imageUrl: resolveHttpsImageUrl(metadata.imageUrls, baseUrl),
    publishedDate:
      cleanOptionalText(readable.publishedTime, ARTICLE_PUBLISHED_DATE_MAX_CHARS) ??
      cleanOptionalText(metadata.publishedDate, ARTICLE_PUBLISHED_DATE_MAX_CHARS),
    siteName:
      cleanOptionalText(readable.siteName, ARTICLE_SITE_NAME_MAX_CHARS) ??
      cleanOptionalText(metadata.siteName, ARTICLE_SITE_NAME_MAX_CHARS),
  };
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const lengthHeader = response.headers.get("content-length");
  const declaredLength = lengthHeader ? Number(lengthHeader) : NaN;
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new ExtractionFailure("transport_overflow", "Source response exceeded the transport limit");
  }

  if (!response.body) {
    return response.text();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new ExtractionFailure("transport_overflow", "Source response exceeded the transport limit");
    }

    text += decoder.decode(value, { stream: true });
  }

  text += decoder.decode();
  return text;
}

class FetchBudget {
  private deadline = AbortSignal.timeout(ARTICLE_FETCH_TIMEOUT_MS);
  requests = 0;
  redirects = 0;

  async fetch(fetchImpl: typeof fetch, input: string): Promise<{ response: Response; url: string }> {
    let url = validateFetchUrl(input);
    while (true) {
      if (this.requests >= MAX_EXTERNAL_FETCHES) {
        throw new ExtractionFailure("fetch_error", "Extraction fetch budget exhausted");
      }
      this.requests += 1;
      const response = await fetchImpl(url.toString(), {
        headers: { "User-Agent": USER_AGENT },
        redirect: "manual",
        signal: this.deadline,
      });
      if (response.status < 300 || response.status > 399) {
        return { response, url: response.url || url.toString() };
      }
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location || this.redirects >= MAX_REDIRECTS) {
        throw new ExtractionFailure("fetch_error", "Source redirect limit exceeded");
      }
      this.redirects += 1;
      url = validateFetchUrl(new URL(location, url).toString());
    }
  }
}

function validateFetchUrl(input: string): URL {
  const url = new URL(input);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    !publicHost(url.hostname) ||
    !!url.port
  ) {
    throw new ExtractionFailure("fetch_error", "Source URL is not allowed");
  }
  return url;
}

async function tryExtractHackmdContent(
  bookmark: BookmarkRecord,
  fetchImpl: typeof fetch,
  budget: FetchBudget,
): Promise<{
  author: string | null;
  contentHtml: string;
  imageUrl: string | null;
  publishedDate: string | null;
  siteName: string | null;
  title: string | null;
  wordCount: number;
} | null> {
  const rawUrl = toHackmdMarkdownUrl(bookmark.url);
  if (!rawUrl) {
    return null;
  }

  const { response } = await budget.fetch(fetchImpl, rawUrl);

  if (!response.ok) {
    return null;
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("text/markdown")) {
    return null;
  }

  const markdown = await readResponseTextWithLimit(response, ARTICLE_BODY_LIMIT_BYTES);
  const renderedHtml = sanitizeClientHtml(renderMarkdownToHtml(markdown));
  const textContent = stripHtml(renderedHtml).trim();

  if (textContent.length < 100) {
    return null;
  }

  if (utf8ByteLength(renderedHtml) > ARTICLE_CONTENT_MAX_BYTES) {
    throw new ExtractionFailure(
      "stored_content_too_large",
      "Sanitized article exceeds the storage limit",
    );
  }

  return {
    author: null,
    contentHtml: renderedHtml,
    imageUrl: null,
    publishedDate: null,
    siteName: "HackMD",
    title: cleanOptionalText(extractMarkdownTitle(markdown), ARTICLE_TITLE_MAX_CHARS),
    wordCount: countWords(textContent),
  };
}

function failureArticleContent(
  bookmark: BookmarkRecord,
  existing: ArticleContentRecord | null,
  generationId: string,
  status: "failed" | "skipped",
  error: ArticleFailureCode,
): ArticleContentRecord {
  const now = nowIso();
  return {
    id: generationId,
    bookmarkId: bookmark.id,
    userId: bookmark.userId,
    title: existing?.title ?? bookmark.title,
    contentHtml: null,
    wordCount: 0,
    author: null,
    publishedDate: null,
    extractionStatus: status,
    failureCode: error,
    extractedAt: now,
    contentSource: "server",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

function bookmarkMetadataForSnapshot(
  bookmark: BookmarkRecord,
  snapshot: Pick<ExtractedSnapshot, "title" | "imageUrl" | "siteName">,
  source: "client" | "server",
  now: string,
): BookmarkRecord | undefined {
  const next = { ...bookmark };
  let changed = false;

  if (snapshot.title) {
    if (source === "client" && bookmark.titleSource !== "user") {
      next.title = snapshot.title;
      next.titleSource = "client";
      changed = next.title !== bookmark.title || next.titleSource !== bookmark.titleSource;
    } else if (source === "server" && bookmark.titleSource === "fallback") {
      next.title = snapshot.title;
      changed = next.title !== bookmark.title;
    }
  }

  if (!bookmark.siteName && snapshot.siteName) {
    next.siteName = snapshot.siteName;
    changed = true;
  }

  if (snapshot.imageUrl && bookmark.imageUrl !== snapshot.imageUrl) {
    next.imageUrl = snapshot.imageUrl;
    changed = true;
  }

  if (!changed) return undefined;
  next.updatedAt = now;
  return next;
}

function currentContentAfterLostWrite(
  options: RunBookmarkExtractionOptions,
  fallback: ArticleContentRecord,
): ArticleContentRecord {
  return (
    options.store.getArticleContentByBookmarkId(options.bookmark.userId, options.bookmark.id) ??
    fallback
  );
}

function persistServerFailure(
  options: RunBookmarkExtractionOptions,
  existing: ArticleContentRecord | null,
  generationId: string,
  status: "failed" | "skipped",
  error: ArticleFailureCode,
): ArticleContentRecord {
  if (existing?.extractionStatus === "complete") {
    return existing;
  }

  const failed = failureArticleContent(options.bookmark, existing, generationId, status, error);
  const result = options.store.recordServerArticleFailure(failed, existing?.id ?? null);
  return result.written ? failed : currentContentAfterLostWrite(options, existing ?? failed);
}

function reviewText(html: string) {
  return parseHTML("<html><body>" + html + "</body></html>")
    .document.body.innerText.replace(/\s+/g, " ")
    .trim();
}

// Compare visible text independent of markup and word boundaries. A preview never
// silently replaces a full copy, even when the publisher padded it.
function replacementReview(existing: ArticleContentRecord, snapshot: ExtractedSnapshot, always = false) {
  if (!existing.contentHtml) return null;
  const saved_chars = reviewText(existing.contentHtml).length;
  const text = reviewText(snapshot.contentHtml);
  const lessComplete = snapshot.preview && !existing.preview;
  return saved_chars > 0 && (always || lessComplete || text.length <= saved_chars * 0.7)
    ? { saved_chars, text }
    : null;
}

function completeArticle(
  bookmark: BookmarkRecord,
  snapshot: ExtractedSnapshot,
  source: "client" | "server",
  id: string,
): ArticleContentRecord {
  const now = nowIso();
  return {
    id,
    bookmarkId: bookmark.id,
    userId: bookmark.userId,
    title: snapshot.title ?? bookmark.title,
    contentHtml: snapshot.contentHtml,
    wordCount: snapshot.wordCount,
    author: snapshot.author,
    publishedDate: snapshot.publishedDate,
    extractionStatus: "complete",
    failureCode: null,
    extractedAt: now,
    contentSource: source,
    preview: snapshot.preview,
    createdAt: now,
    updatedAt: now,
  };
}

export function runCapturedPageExtraction(options: {
  store: Store;
  bookmark: BookmarkRecord;
  documentHtml: string;
  base?: string;
  approval?: string;
  reviewOnly?: boolean;
  fullOnly?: boolean;
  secret: string;
}) {
  const { store, bookmark: saved, base, approval } = options;
  const existing = store.getArticleContentByBookmarkId(saved.userId, saved.id);
  const current = existing?.extractionStatus === "complete" ? existing : null;
  // The client is working from a copy that no longer exists.
  if (!current && (options.reviewOnly || base !== undefined || approval)) return { outcome: "stale" } as const;
  let snapshot: ExtractedSnapshot;
  try {
    snapshot = extractReadableSnapshot({ documentHtml: options.documentHtml, baseUrl: saved.url });
  } catch (error) {
    if (!(error instanceof ExtractionFailure)) throw error;
    if (current) return { outcome: "failed_preserved" } as const;
    store.ensureJob(saved);
    return { outcome: "failed_pending" } as const;
  }
  // An explicit upgrade should leave the saved copy, audio and links intact
  // when the publisher is still showing an excerpt.
  if (current && options.fullOnly && snapshot.preview) return { outcome: "failed_preserved" } as const;
  if (current) {
    // A retry of a save that already landed is not a conflict, whatever the client last saw.
    if (current.contentHtml === snapshot.contentHtml) return { outcome: "unchanged" } as const;
    if (!options.reviewOnly && base !== current.id) return { outcome: "stale" } as const;
    // Only the exact reviewed snapshot can replace this particular generation.
    const proof = () =>
      createHmac("sha256", options.secret)
        .update(JSON.stringify(["replace", saved.userId, saved.id, current.id, snapshot]))
        .digest("hex");
    if (approval && approval !== proof()) return { outcome: "stale" } as const;
    if (!approval || options.reviewOnly) {
      const review = replacementReview(current, snapshot, options.reviewOnly);
      if (review) return { outcome: "review", review: { ...review, approval: proof() } } as const;
      if (options.reviewOnly) return { outcome: "stale" } as const;
    }
  }
  const complete = completeArticle(saved, snapshot, "client", makeId());
  const bookmark = bookmarkMetadataForSnapshot(saved, snapshot, "client", complete.updatedAt);
  const result = store.putClientArticleContent(complete, bookmark, existing?.id ?? null);
  return { outcome: result.written ? "captured" : "stale" } as const;
}

export async function runBookmarkExtraction(
  options: RunBookmarkExtractionOptions,
): Promise<ArticleContentRecord> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const existing = options.store.getArticleContentByBookmarkId(
    options.bookmark.userId,
    options.bookmark.id,
  );

  if (existing?.extractionStatus === "complete" && !options.force) {
    return existing;
  }

  const generationId = makeId();
  const budget = new FetchBudget();

  try {
    let snapshot: ExtractedSnapshot | null = null;
    try {
      const hackmd = await tryExtractHackmdContent(options.bookmark, fetchImpl, budget);
      if (hackmd) {
        snapshot = {
          ...hackmd,
          textContent: stripHtml(hackmd.contentHtml).trim(),
          preview: false,
        };
      }
    } catch {
      snapshot = null;
    }

    if (!snapshot) {
      const { response, url: responseUrl } = await budget.fetch(fetchImpl, options.bookmark.url);

      if (!response.ok) {
        const reason =
          response.status === 401 || response.status === 403 ? "access_denied" : "fetch_error";
        return persistServerFailure(options, existing, generationId, "failed", reason);
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("text/html")) {
        return persistServerFailure(
          options,
          existing,
          generationId,
          "skipped",
          "unsupported_content_type",
        );
      }

      const html = await readResponseTextWithLimit(response, ARTICLE_BODY_LIMIT_BYTES);
      snapshot = extractReadableSnapshot({
        documentHtml: html,
        baseUrl: responseUrl,
      });
    }

    if (
      existing?.extractionStatus === "complete" &&
      (existing.contentHtml === snapshot.contentHtml || replacementReview(existing, snapshot))
    )
      return existing;
    const complete = completeArticle(options.bookmark, snapshot, "server", generationId);
    const bookmark = bookmarkMetadataForSnapshot(
      options.bookmark,
      snapshot,
      "server",
      complete.updatedAt,
    );
    const result = options.store.putServerArticleContent(complete, bookmark, existing?.id ?? null);
    if (!result.written) {
      return currentContentAfterLostWrite(options, existing ?? complete);
    }
    return complete;
  } catch (error) {
    const reason =
      error instanceof ExtractionFailure
        ? error.reason
        : error instanceof Error && error.message.includes("timeout")
          ? "timeout"
          : "fetch_error";
    return persistServerFailure(options, existing, generationId, "failed", reason);
  }
}
