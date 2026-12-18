import { createHmac } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { publicHost } from "./network";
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
import { appendFootnotes, blockText, readingText } from "./footnotes";
import { sanitizeClientHtml } from "./sanitize";
import { isPreviewCopy } from "./completeness";
import { cleanArticleHtml } from "./article-cleanup";
import { cleanOptionalText, ExtractionFailure, parseReadableDocument } from "./readable-page";
import { makeId, nowIso } from "./utils";
import type { Store } from "./store";
import type { ArticleContentRecord, BookmarkRecord } from "./types";

export { ExtractionFailure, scopeDocumentToSingleArticle } from "./readable-page";

const ARTICLE_FETCH_TIMEOUT_MS = 10_000;
const ARTICLE_BODY_LIMIT_BYTES = CAPTURE_REQUEST_MAX_BYTES;
const MAX_EXTERNAL_FETCHES = 4;
const MAX_REDIRECTS = 2;
const USER_AGENT = "url-keep/1.0";
type RunBookmarkExtractionOptions = {
  store: Store;
  bookmark: BookmarkRecord;
  force?: boolean;
  fetchImpl?: typeof fetch;
};

const GATE_MAX_WORDS = 100;

const wordSegmenter = new Intl.Segmenter("und", { granularity: "word" });
export function countWords(value: string): number {
  const trimmed = value.trim();
  // In writing systems without spaces between words, counting spaces
  // alone can make a complete article look like a very short teaser.
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u.test(trimmed)) {
    let count = 0;
    for (const item of wordSegmenter.segment(trimmed)) if (item.isWordLike) count++;
    return count;
  }
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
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
  const { metadata, readable, notes, introduction } = parseReadableDocument(input.documentHtml, cleanup, baseUrl);
  const textContent = readable?.content ? blockText(readable.content) : "";

  const words = countWords(textContent);
  if (metadata.gate && words < GATE_MAX_WORDS) {
    throw new ExtractionFailure("access_denied", "The site answered with a gate instead of the page");
  }
  // A confirmed excerpt in a compact writing system may be less than
  // 100 characters. It remains a preview and can't displace a full save.
  const minimum = metadata.clipped && words >= 20 ? 70 : 100;
  if (!readable?.content || textContent.length < minimum) {
    throw new ExtractionFailure("no_readable_content", "No readable article content was found");
  }

  const title = cleanOptionalText(metadata.headline ?? readable.title, ARTICLE_TITLE_MAX_CHARS);
  const author =
    cleanOptionalText(readable.byline, ARTICLE_AUTHOR_MAX_CHARS) ??
    cleanOptionalText(metadata.author, ARTICLE_AUTHOR_MAX_CHARS);
  // Only the extracted body determines completeness, never appended notes.
  const preview = metadata.clipped || isPreviewCopy({ text: textContent, words, markers: metadata.access });
  if (!preview && introduction && introduction !== title && !textContent.includes(introduction)) {
    const lead = readable.content.ownerDocument.createElement("p");
    lead.textContent = introduction;
    readable.content.prepend(lead);
  }
  const resolved = resolveArticleUrls(appendFootnotes(readable.content.innerHTML, notes, preview), baseUrl);
  const contentHtml = sanitizeClientHtml(
    cleanup ? cleanArticleHtml(resolved, { title, author }) : resolved,
  );
  const sanitizedText = readingText(contentHtml).trim();
  if (sanitizedText.length < minimum) {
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

// Browser captures are already Unicode. On the server, prefer a byte
// order mark and the HTTP declaration, then check UTF-8 and early metadata.
export function decodeArticleSource(bytes: Uint8Array, contentType: string): string {
  const charset = (value: string) => /(?:^|;)\s*charset\s*=\s*["']?([a-z0-9._-]+)/i.exec(value)?.[1];
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "utf-8" :
    bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  if (bom) return new TextDecoder(bom).decode(bytes);
  const declared = charset(contentType);
  if (declared) {
    try { return new TextDecoder(declared).decode(bytes); } catch { /* Try the document. */ }
  }
  // Archived pages can be re-encoded as UTF-8 with a stale meta tag.
  // Don't turn intact Japanese or accented text into mojibake.
  if (isUtf8(bytes)) return new TextDecoder().decode(bytes);
  const start = new TextDecoder().decode(bytes.subarray(0, 4096));
  if (/charset/i.test(start) && /html/i.test(contentType)) {
    const { document } = parseHTML(start);
    for (const meta of document.querySelectorAll("meta")) {
      const attrs = new Map([...meta.attributes].map(attr => [attr.name.toLowerCase(), attr.value.trim()]));
      const label = attrs.get("charset") || (attrs.get("http-equiv")?.toLowerCase() === "content-type" &&
        charset(attrs.get("content") ?? ""));
      if (!label || /^utf-16/i.test(label)) continue;
      try { return new TextDecoder(label).decode(bytes); } catch { /* Ignore unsupported declarations. */ }
    }
  }
  return new TextDecoder().decode(bytes);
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
  const parts: Uint8Array[] = [];
  let totalBytes = 0;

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

    parts.push(value);
  }

  return decodeArticleSource(Buffer.concat(parts, totalBytes), response.headers.get("content-type") ?? "");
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
  const textContent = readingText(renderedHtml);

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
          textContent: readingText(hackmd.contentHtml),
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
      if (!/^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(contentType)) {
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
