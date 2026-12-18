import { xAddress, xHasCopy, xTitle, type XSummary } from "@url-keep/shared";
import type { SVGProps } from "react";
import type { LibraryBookmark } from "../offline/db";

export function XMark({
  size = 18,
  strokeWidth: _stroke,
  ...rest
}: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...rest}>
      <path d="M18.9 2H22l-7.4 8.48L23.3 22h-6.82l-5.34-6.99L5.02 22H1.9l7.78-8.9L1.33 2h6.99l4.83 6.39L18.9 2Zm-1.2 18h1.9L7.25 3.9H5.24L17.7 20Z" />
    </svg>
  );
}

export function xLabel(x: XSummary) {
  if (x.status === "loading" && !x.version) return "loading…";
  if (!xHasCopy(x))
    return x.status === "unavailable" ? "unavailable" : x.article ? "X Article" : "link only";
  if (x.article)
    return x.words ? "Article · " + Math.max(1, Math.ceil(x.words / 230)) + " min" : "X Article";
  return x.count === 1 ? "1 post" : x.count + " posts";
}

export function shelf(b: LibraryBookmark) {
  return b.x ? "x" : b.bucket;
}

// An offline library from a previous app version has no X metadata yet.
export function asXBookmark(item: LibraryBookmark): LibraryBookmark {
  if (item.extraction_status === "complete" || item.bucket !== "reading") return item;
  const address = xAddress(item.url);
  if (!address) return item;
  const x: XSummary = item.x ?? {
    post_id: address.id,
    article: address.article,
    words: 0,
    status: "link",
    name: null,
    handle: address.handle,
    title: xTitle(item.title, address.handle),
    group_id: null,
    version: null,
    count: 0,
    partial: false,
    expires_at: null,
  };
  return { ...item, x, title: item.title_source === "user" ? item.title : x.title, image_url: null };
}

export type LibraryRow = LibraryBookmark & { saves?: LibraryBookmark[] };

export function libraryRows(items: LibraryBookmark[], query = "") {
  const rows: LibraryRow[] = [];
  const groups = new Map<string, LibraryRow>();
  for (const raw of items) {
    const item = asXBookmark(raw);
    if (!item.x) {
      rows.push(item);
      continue;
    }
    const key = item.x.group_id || "post-" + item.x.post_id;
    const previous = groups.get(key);
    if (previous) {
      previous.saves!.push(item);
    } else {
      const row = { ...item, saves: [item] };
      groups.set(key, row);
      rows.push(row);
    }
  }
  for (const group of groups.values()) {
    const renamed = group
      .saves!.filter((s) => s.title_source === "user")
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
    if (renamed) group.title = renamed.title;
  }
  return searchRows(rows, query);
}

// Rows are immutable within a snapshot. Build the search text only when someone searches.
const searchIndex = new WeakMap<LibraryBookmark, string>();
export function searchRows(rows: LibraryRow[], query: string) {
  if (!query) return rows;
  function matches(b: LibraryBookmark) {
    let text = searchIndex.get(b);
    if (text === undefined) {
      text = [b.title, b.url, b.site_name, b.author, b.x?.name, b.x?.handle && "@" + b.x.handle]
        .join(" ").toLowerCase();
      searchIndex.set(b, text);
    }
    return text.includes(query);
  }
  return rows.filter(row => row.saves ? row.saves.some(matches) : matches(row));
}
