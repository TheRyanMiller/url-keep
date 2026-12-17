import type { Store } from "./store";
import {
  canonicalizeBookmarkUrl,
  classifyBookmarkUrl,
  isHackmdRawMarkdownUrl,
  type CreateBookmarkRequest,
} from "@url-keep/shared";
import { normalizeUrl, validateHttpsImageUrl, makeId, nowIso, deriveFallbackTitle } from "./utils";
import { queueX } from "./x/storage";
import { errorResponse } from "./http";
export function saveBookmark(store: Store, userId: string, parsed: CreateBookmarkRequest, enableX = false) {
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
  const siteName = parsed.site_name?.trim() || null;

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
      siteName,
      savedVia: parsed.saved_via,
      createdAt: now,
      updatedAt: now,
    } as const;

    if (store.insertBookmark(bookmark, classification.autoExtract, enableX))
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
  // Supply only the page's own fields. Displayed metadata can include temporary
  // provider results that must never be copied onto the underlying bookmark.
  const nextBookmark = {
    ...existing,
    bucket: classification.bucket,
    title: trimmedTitle || existing.title,
    titleSource: trimmedTitle ? "client" : existing.titleSource,
    imageUrl,
    siteName,
    updatedAt: now,
  } as const;
  store.mergeBookmark(nextBookmark);
  if (enableX && !classification.autoExtract && classification.bucket === "reading")
    queueX(store.db, userId, existing.id);
  if (classification.autoExtract && existingContent?.extractionStatus !== "complete")
    store.ensureJob(nextBookmark);
  return {
    bookmark: store.getBookmarkById(userId, nextBookmark.id) ?? nextBookmark,
    content: existingContent,
    created: false,
  };
}
