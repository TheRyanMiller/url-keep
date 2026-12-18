import { xHasCopy, toReadableBookmarkUrl, type Bookmark } from "@url-keep/shared";

export type BookmarkDestination =
  | { kind: "reader" | "watch" | "x"; href: string }
  | { kind: "source"; href: string }
  | { kind: "unavailable"; href: null };

export function resolveBookmarkDestination(
  bookmark: Bookmark,
  online: boolean,
  availableOffline: boolean,
  lookup = false,
): BookmarkDestination {
  if (bookmark.x && ((online && lookup) || (xHasCopy(bookmark.x) && (online || availableOffline))))
    return { kind: "x", href: "/x/" + bookmark.id };
  // The server names the videos this app can play. Any other video opens at its source.
  // The player still shows the title, watch status and share action without a stream.
  if (bookmark.video) {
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
