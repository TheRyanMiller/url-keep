import { toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";

export type BookmarkDestination =
  | { kind: "reader" | "watch"; href: string }
  | { kind: "source"; href: string }
  | { kind: "unavailable"; href: null };

export function resolveBookmarkDestination(
  bookmark: Bookmark,
  online: boolean,
  availableOffline: boolean,
): BookmarkDestination {
  // The server names the videos this app can play. Any other video opens at its source.
  if (bookmark.video && (online || availableOffline)) {
    return { kind: "watch", href: `/watch/${bookmark.id}` };
  }
  if (
    bookmark.bucket === "reading"
    && bookmark.extraction_status === "complete"
    && (online || availableOffline)
  ) {
    return { kind: "reader", href: `/read/${bookmark.id}` };
  }
  if (online) {
    return { kind: "source", href: toReadableBookmarkUrl(bookmark.url) };
  }
  return { kind: "unavailable", href: null };
}
