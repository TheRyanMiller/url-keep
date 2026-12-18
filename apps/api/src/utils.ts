import { hash, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { canonicalizeBookmarkUrl, videoIdentity, videoInfo, xAddress } from "@url-keep/shared";
import type { BookmarkRecord } from "./types";

const derive = promisify(pbkdf2);
const passwordRounds = 600_000;
const passwordFormat = "pbkdf2_sha256$" + passwordRounds + "$";

export function nowIso(): string {
  return new Date().toISOString();
}

export function makeId(): string {
  return crypto.randomUUID();
}

export function makeOpaqueToken(): string {
  return "uk_" + randomBytes(32).toString("hex");
}

export function makeShareToken() {
  return randomBytes(16).toString("hex");
}

export function hashToken(token: string, pepper: string) {
  return hash("sha256", token + pepper);
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, passwordRounds, 32, "sha256");
  return passwordFormat + salt.toString("hex") + "$" + key.toString("hex");
}

export async function verifyPassword(password: string, stored?: string) {
  const parts =
    stored?.startsWith(passwordFormat) &&
    /^([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(stored.slice(passwordFormat.length));
  // Do the same password work for unknown accounts.
  const salt = parts ? Buffer.from(parts[1], "hex") : Buffer.alloc(16);
  const key = await derive(password, salt, passwordRounds, 32, "sha256");
  return !!parts && timingSafeEqual(key, Buffer.from(parts[2], "hex"));
}

export function normalizeUrl(input: string): string {
  const url = new URL(canonicalizeBookmarkUrl(input));
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("URL must use http or https");
  }
  if (url.username || url.password) throw new Error("Remove credentials from the URL");
  url.hash = "";
  // Phone shares and browser saves of the same story use one lookup key.
  if (/^(?:www\.)?nytimes\.com$/.test(url.hostname) && /^\/\d{4}\/\d{2}\/\d{2}\/.+\.html$/.test(url.pathname) &&
      url.search === "?smid=nytcore-ios-share") url.search = "";
  const page = url.toString();
  const x = xAddress(page);
  return x ? "https://x.com/i/status/" + x.id : videoIdentity(page) ?? page;
}

export function deriveFallbackTitle(normalizedUrl: string): string {
  try {
    const url = new URL(normalizedUrl);
    const video = videoInfo(normalizedUrl);
    if (video?.provider === "file")
      return decodeURIComponent(url.pathname.split("/").pop()!).slice(0, 300);
    if (video)
      return (
        (video.provider === "youtube" ? "YouTube" : video.provider === "vimeo" ? "Vimeo" : "Loom") +
        " · " +
        video.id
      );
    return url.hostname || normalizedUrl;
  } catch {
    return normalizedUrl;
  }
}

export function validateHttpsImageUrl(input: string | undefined): string | null {
  if (!input) {
    return null;
  }

  const url = new URL(input);
  if (url.protocol !== "https:") {
    throw new Error("image_url must be an absolute https URL");
  }

  return url.toString();
}

// shareOrigin is null when this server does not publish reader links.
export function bookmarkToApi(bookmark: BookmarkRecord, shareOrigin: string | null) {
  return {
    id: bookmark.id,
    url: bookmark.url,
    normalized_url: bookmark.normalizedUrl,
    bucket: bookmark.bucket,
    video: bookmark.bucket === "videos" ? videoInfo(bookmark.url) ?? undefined : undefined,
    title: bookmark.title,
    title_source: bookmark.titleSource,
    image_url: bookmark.imageUrl,
    site_name: bookmark.siteName,
    saved_via: bookmark.savedVia,
    created_at: bookmark.createdAt,
    updated_at: bookmark.updatedAt,
    extraction_status: bookmark.extractionStatus ?? null,
    share_url: shareOrigin && bookmark.shareId ? `${shareOrigin}/s/${bookmark.shareId}` : null,
  };
}

export function encodeCursor(bookmark: Pick<BookmarkRecord, "createdAt" | "id">) {
  const value = `${bookmark.createdAt}|${bookmark.id}`;
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeCursor(cursor: string | undefined): { createdAt: string; id: string } | null {
  if (!cursor) {
    return null;
  }

  try {
    const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(`${padded}${"=".repeat((4 - (padded.length % 4)) % 4)}`);
    const [createdAt, id] = decoded.split("|");
    if (!createdAt || !id) {
      return null;
    }

    return { createdAt, id };
  } catch {
    return null;
  }
}

export function shouldRefreshLastUsed(lastUsedAt: string | null, now: string): boolean {
  if (!lastUsedAt) {
    return true;
  }

  const thenMs = Date.parse(lastUsedAt);
  const nowMs = Date.parse(now);
  return Number.isFinite(thenMs) && Number.isFinite(nowMs)
    ? nowMs - thenMs >= 60 * 60 * 1000
    : true;
}
