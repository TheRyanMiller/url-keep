import type { Store } from "./store";
import {
  canonicalizeBookmarkUrl,
  classifyBookmarkUrl,
  isHackmdRawMarkdownUrl,
  type CreateBookmarkRequest,
} from "@url-keep/shared";
import { normalizeUrl, validateHttpsImageUrl, makeId, nowIso, deriveFallbackTitle } from "./utils";
import { errorResponse } from "./http";
export function saveBookmark(store: Store, userId: string, parsed: CreateBookmarkRequest) {
  let normalizedUrl: string;
  let canonicalUrl: string;
  let imageUrl: string | null;

  try {
    canonicalUrl = canonicalizeBookmarkUrl(parsed.url);
    normalizedUrl = normalizeUrl(parsed.url);
    imageUrl = validateHttpsImageUrl(parsed.image_url);
  } catch (error) {
    return errorResponse(
      "invalid_request",
      error instanceof Error ? error.message : "Invalid bookmark input",
      400,
    );
  }

  const now = nowIso();
  let existing = store.getBookmarkByNormalizedUrl(userId, normalizedUrl);
  const trimmedTitle = isHackmdRawMarkdownUrl(parsed.url) ? undefined : parsed.title?.trim();
  const classification = classifyBookmarkUrl(normalizedUrl);

  if (!existing) {
    const title = trimmedTitle || deriveFallbackTitle(normalizedUrl);
    const titleSource = trimmedTitle ? "client" : "fallback";
    const bookmark = {
      id: makeId(),
      userId: userId,
      url: canonicalUrl,
      normalizedUrl,
      bucket: classification.bucket,
      title,
      titleSource,
      imageUrl,
      siteName: parsed.site_name?.trim() || null,
      savedVia: parsed.saved_via,
      createdAt: now,
      updatedAt: now,
    } as const;

    if (store.insertBookmark(bookmark, classification.autoExtract))
      return {
        bookmark: {
          ...bookmark,
          extractionStatus: classification.autoExtract ? ("pending" as const) : null,
        },
        content: null,
        created: true,
      };
    // Another client may have saved this URL between the lookup and insert.
    existing = store.getBookmarkByNormalizedUrl(userId, normalizedUrl);
    if (!existing) return errorResponse("not_found", "Bookmark was removed", 404);
  }

  const existingContent = store.getArticleContentByBookmarkId(userId, existing.id);
  if (existingContent?.extractionStatus === "complete" && classification.bucket === "videos")
    return { bookmark: existing, content: existingContent, created: false };
  const nextBookmark = { ...existing, bucket: classification.bucket };

  if (existing.titleSource === "fallback" && trimmedTitle) {
    nextBookmark.title = trimmedTitle;
    nextBookmark.titleSource = "client";
  }

  if (!existing.imageUrl && imageUrl) {
    nextBookmark.imageUrl = imageUrl;
  }

  if (!existing.siteName && parsed.site_name?.trim()) {
    nextBookmark.siteName = parsed.site_name.trim();
  }

  if (
    nextBookmark.bucket !== existing.bucket ||
    nextBookmark.titleSource !== existing.titleSource ||
    nextBookmark.imageUrl !== existing.imageUrl ||
    nextBookmark.siteName !== existing.siteName
  ) {
    nextBookmark.updatedAt = now;
    store.mergeBookmark(nextBookmark);
  }
  if (classification.autoExtract && existingContent?.extractionStatus !== "complete")
    store.ensureJob(nextBookmark);
  return {
    bookmark: store.getBookmarkById(userId, nextBookmark.id) ?? nextBookmark,
    content: existingContent,
    created: false,
  };
}
