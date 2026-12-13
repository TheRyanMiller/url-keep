import type { Database } from "./database";
import type {
  ArticleFailureCode,
  BookmarkBucket,
  ContentSource,
  ExtractionStatus,
  InternalTitleSource,
  SavedVia,
  ReadyNarrationSummary,
} from "@url-keep/shared";

export type ServerContext = {
  DB: Database;
  DOWNLOADS?: import("./video-downloads").VideoDownloads;
  PUBLIC_ORIGIN: string;
  PUBLIC_SHARING?: string;
  FETCH_PAGE?: typeof fetch;
  SOURCE_IP?: string;
  TOKEN_PEPPER: string;
  NARRATION_SERVICE_ORIGIN?: string;
  NARRATION_SERVICE_TOKEN?: string;
};

export type UserRecord = {
  id: string;
  email: string;
  passwordHash: string;
  owner?: boolean;
  createdAt: string;
};

export type AccessTokenRecord = {
  id: string;
  userId: string;
  name: string;
  tokenHash: string;
  kind: "device" | "web" | "save" | "read";
  expiresAt: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type BookmarkRecord = {
  id: string;
  userId: string;
  url: string;
  normalizedUrl: string;
  bucket: BookmarkBucket;
  title: string;
  titleSource: InternalTitleSource;
  imageUrl: string | null;
  siteName: string | null;
  savedVia: SavedVia;
  createdAt: string;
  updatedAt: string;
  extractionStatus?: ExtractionStatus | null;
  // The public reader link's ID while one is live.
  shareId?: string | null;
};

export type { ContentSource };

export type ArticleContentRecord = {
  id: string;
  bookmarkId: string;
  userId: string;
  title: string;
  contentHtml: string | null;
  wordCount: number;
  author: string | null;
  publishedDate: string | null;
  extractionStatus: ExtractionStatus;
  failureCode: ArticleFailureCode | null;
  extractedAt: string | null;
  contentSource: ContentSource | null;
  createdAt: string;
  updatedAt: string;
  // Only what a paywall or sign-up wall showed. Absent means a full copy.
  preview?: boolean;
};

export type BookmarkShareRecord = {
  bookmarkId: string;
  userId: string;
  shareId: string;
  enabledAt: string;
  revokedAt: string | null;
};

export type PublicShareLookupRecord = {
  bookmark: BookmarkRecord;
  content: ArticleContentRecord | null;
  share: BookmarkShareRecord;
};

export type ManifestListOptions = {
  limit: number;
  cursor?: string;
};

export type ManifestItemRecord = {
  bookmark: BookmarkRecord;
  content: ArticleContentRecord | null;
  narration: ReadyNarrationSummary | null;
};

export type ManifestResult = {
  items: ManifestItemRecord[];
  nextCursor: string | null;
};

export type ArticleBodyRecord = {
  articleId: string;
  contentHtml: string;
};

export type PublicArticleBodyRecord = ArticleBodyRecord;

export type NarrationStatus = "pending" | "ready" | "failed";

export type NarrationRecord = {
  id: string;
  articleId: string;
  serviceJobId: string;
  textSha256: string;
  status: NarrationStatus;
  retryCount: 0 | 1;
  engineFingerprint: string | null;
  errorCode: string | null;
  audioSha256: string | null;
  byteSize: number | null;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type ArticleContentWriteResult = {
  written: boolean;
};

export type AuthContext = {
  user: UserRecord;
  token: AccessTokenRecord;
};
