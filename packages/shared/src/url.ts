import { videoInfo } from "./video";
import { z } from "zod";
function tryParseAbsoluteUrl(input: string): URL | null {
  try {
    return new URL(input.trim());
  } catch {
    return null;
  }
}

function isHackmdHostname(hostname: string): boolean {
  return hostname.toLowerCase() === "hackmd.io";
}

function normalizeHackmdPath(pathname: string): string {
  let next = pathname;

  if (next.endsWith("/edit")) {
    next = next.slice(0, -5);
  }

  if (next.endsWith(".md")) {
    next = next.slice(0, -3);
  }

  return next || "/";
}

export function isHackmdRawMarkdownUrl(input: string): boolean {
  const url = tryParseAbsoluteUrl(input);
  return !!url && isHackmdHostname(url.hostname) && url.pathname.endsWith(".md");
}

export function canonicalizeBookmarkUrl(input: string): string {
  const trimmed = input.trim();
  const url = tryParseAbsoluteUrl(trimmed);

  if (!url || !isHackmdHostname(url.hostname)) {
    return trimmed;
  }

  url.pathname = normalizeHackmdPath(url.pathname);
  url.search = "";
  url.hash = "";

  return url.toString();
}

export function toReadableBookmarkUrl(input: string): string {
  const canonical = canonicalizeBookmarkUrl(input);
  const url = tryParseAbsoluteUrl(canonical);

  if (!url || !isHackmdHostname(url.hostname)) {
    return canonical;
  }

  url.search = "?type=view";
  return url.toString();
}

export function toHackmdMarkdownUrl(input: string): string | null {
  const canonical = canonicalizeBookmarkUrl(input);
  const url = tryParseAbsoluteUrl(canonical);

  if (!url || !isHackmdHostname(url.hostname)) {
    return null;
  }

  const normalizedPath = normalizeHackmdPath(url.pathname);
  if (normalizedPath === "/") {
    return null;
  }

  url.pathname = `${normalizedPath}.md`;
  url.search = "?no-meta";
  url.hash = "";

  return url.toString();
}

export const bookmarkBucketSchema = z.enum(["reading", "videos"]);

export type BookmarkBucket = z.infer<typeof bookmarkBucketSchema>;

export type BookmarkClassification = {
  bucket: BookmarkBucket;
  autoExtract: boolean;
  defaultAction: "open" | "watch" | null;
};

function normalizeBookmarkHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function defaultBookmarkClassification(): BookmarkClassification {
  return {
    bucket: "reading",
    autoExtract: true,
    defaultAction: null,
  };
}

function isYoutubeVideoUrl(url: URL): boolean {
  const hostname = normalizeBookmarkHostname(url.hostname);
  const pathname = url.pathname.toLowerCase();

  if (hostname === "youtu.be") {
    return pathname !== "/" && pathname.length > 1;
  }

  if (hostname !== "youtube.com" && hostname !== "m.youtube.com") {
    return false;
  }

  return pathname === "/watch" || pathname.startsWith("/shorts/");
}

function isLoomShareUrl(url: URL): boolean {
  return (
    normalizeBookmarkHostname(url.hostname) === "loom.com" &&
    url.pathname.toLowerCase().startsWith("/share/")
  );
}

function isVimeoVideoUrl(url: URL): boolean {
  const hostname = normalizeBookmarkHostname(url.hostname);
  const pathname = url.pathname.toLowerCase();

  if (hostname === "player.vimeo.com") {
    return /^\/video\/\d+(?:\/|$)/.test(pathname);
  }

  return hostname === "vimeo.com" && /^\/\d+(?:\/|$)/.test(pathname);
}

function isNonReaderReadingUrl(url: URL): boolean {
  const hostname = normalizeBookmarkHostname(url.hostname);
  const pathname = url.pathname.toLowerCase();
  if (hostname !== "x.com" && hostname !== "twitter.com" && hostname !== "mobile.twitter.com") {
    return false;
  }

  return /^\/[^/]+\/status\/[^/]+/.test(pathname);
}

export function classifyBookmarkUrl(input: string): BookmarkClassification {
  const canonical = canonicalizeBookmarkUrl(input);
  const url = tryParseAbsoluteUrl(canonical);

  if (!url) {
    return defaultBookmarkClassification();
  }

  if (videoInfo(canonical) || isYoutubeVideoUrl(url) || isLoomShareUrl(url) || isVimeoVideoUrl(url)) {
    return {
      bucket: "videos",
      autoExtract: false,
      defaultAction: "watch",
    };
  }

  if (isNonReaderReadingUrl(url)) {
    return {
      bucket: "reading",
      autoExtract: false,
      defaultAction: "open",
    };
  }

  return defaultBookmarkClassification();
}

// A server is one origin. Paths, embedded credentials and silent fallbacks are ambiguous.
export function serverOrigin(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter the full URL of your URL Keep server.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.href !== url.origin + "/" ||
    (url.protocol !== "https:" && !(local && url.protocol === "http:"))
  ) {
    throw new Error("Use an HTTPS server URL without a path, query or credentials.");
  }
  return url.origin;
}
