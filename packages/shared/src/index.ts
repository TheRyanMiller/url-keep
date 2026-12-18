import { z } from "zod";
import { xSummarySchema } from "./x";
export * from "./x";

// Shared schemas also run inside a strict browser and extension CSP.
z.config({ jitless: true });

export const CAPTURE_REQUEST_MAX_BYTES = 5 * 1024 * 1024;
export const CAPTURE_PREFLIGHT_MAX_BYTES = 4.5 * 1024 * 1024;
export const ARTICLE_CONTENT_MAX_BYTES = 1_500_000;
export const ARTICLE_TITLE_MAX_CHARS = 300;
export const ARTICLE_SITE_NAME_MAX_CHARS = 120;
export const ARTICLE_AUTHOR_MAX_CHARS = 300;
export const ARTICLE_PUBLISHED_DATE_MAX_CHARS = 100;
export const MANIFEST_MAX_LIMIT = 100;
// Keep the first screen small. Compatible clients can fetch more per subsequent trip.
export const MANIFEST_BATCH_LIMIT = 500;

import { bookmarkBucketSchema } from "./url";
export * from "./url";
export * from "./video";
export * from "./sanitizer";
export * from "./footnotes";

export const instanceSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  epoch: z.string().regex(/^[a-f0-9]{32}$/),
  protocol: z.literal(1),
  setup_required: z.boolean(),
  capabilities: z.object({ narration: z.boolean(), public_sharing: z.boolean(), x_threads: z.boolean().optional() }),
  limits: z.object({ capture_bytes: z.number().int().positive() }),
});
export type Instance = z.infer<typeof instanceSchema>;
export const emailSchema = z.string().trim().email().max(254).toLowerCase();
export const PASSWORD_MIN_LENGTH = 8;
export const newPasswordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(512);
export const redeemSchema = z.object({
  email: emailSchema,
  password: newPasswordSchema,
  code: z.string().trim().min(16).max(256),
});
export const issueCodeSchema = z.object({ email: emailSchema, kind: z.enum(["invite", "recover"]) });
export const codeSchema = z.object({ code: z.string(), expires_at: z.string() });
export const confirmPasswordSchema = z.object({ password: z.string().min(1).max(512) });
export const savedViaSchema = z.enum(["web", "mobile_web", "extension", "ios_share"]);

export const internalTitleSourceSchema = z.enum(["fallback", "client", "user"]);

export const userSchema = z.object({
  id: z.string(),
  email: emailSchema,
  owner: z.boolean(),
});

export const tokenItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
  current: z.boolean(),
  kind: z.enum(["device", "web", "read", "save"]),
  expires_at: z.string(),
});

export const extractionStatusSchema = z.enum(["pending", "complete", "failed", "skipped"]);

export const bookmarkSchema = z.object({
  id: z.string(),
  url: z.string().url(),
  normalized_url: z.string().url(),
  bucket: bookmarkBucketSchema,
  x: xSummarySchema.optional(),
  video: z.object({
    provider: z.enum(["youtube", "vimeo", "loom", "file"]),
    id: z.string(),
    start: z.number().int().nonnegative(),
  }).optional(),
  title: z.string(),
  title_source: internalTitleSourceSchema,
  image_url: z.string().url().nullable(),
  site_name: z.string().nullable(),
  saved_via: savedViaSchema,
  created_at: z.string(),
  updated_at: z.string(),
  extraction_status: extractionStatusSchema.nullable(),
  // The live public reader link.
  share_url: z.string().url().nullable(),
});

export const contentSourceSchema = z.enum(["client", "server"]);

export const articleFailureCodeSchema = z.enum([
  "invalid_base_url",
  "access_denied",
  "fetch_error",
  "timeout",
  "unsupported_content_type",
  "transport_overflow",
  "stored_content_too_large",
  "no_readable_content",
  "parse_error",
  "readability_error",
  "unknown",
]);

export const articleMetadataSchema = z.object({
  id: z.string().uuid(),
  status: extractionStatusSchema,
  failure_code: articleFailureCodeSchema.nullable(),
  title: z.string(),
  word_count: z.number().int().nonnegative(),
  author: z.string().nullable(),
  published_date: z.string().nullable(),
  content_source: contentSourceSchema.nullable(),
  // Possibly only what a paywall or sign-up wall showed.
  preview: z.boolean(),
  updated_at: z.string(),
});

export const narrationAudioSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  byte_size: z.number().int().positive(),
  duration_ms: z.number().int().positive(),
});

export const narrationSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["pending", "ready", "failed"]),
  retryable: z.boolean(),
  error_code: z.string().nullable(),
  audio: narrationAudioSchema.nullable(),
});

export const narrationResponseSchema = z.object({
  item: narrationSchema,
});

export const readyNarrationSummarySchema = narrationAudioSchema.extend({
  id: z.string().uuid(),
  article_id: z.string().uuid(),
});

export const bookmarkMutationItemSchema = z.object({
  bookmark: bookmarkSchema,
  article: articleMetadataSchema.nullable(),
});

export const bookmarkMutationResponseSchema = z.object({
  item: bookmarkMutationItemSchema,
});

export const bookmarkSaveResponseSchema = bookmarkMutationResponseSchema.extend({
  outcome: z.enum(["link_saved", "queued", "preserved"]),
});

export const captureResponseSchema = z.discriminatedUnion("outcome", [
  bookmarkMutationResponseSchema.extend({
    outcome: z.enum(["captured", "unchanged", "stale", "failed_preserved", "failed_pending"]),
  }),
  bookmarkMutationResponseSchema.extend({
    outcome: z.literal("review"),
    review: z.object({
      approval: z.string().regex(/^[a-f0-9]{64}$/),
      saved_chars: z.number().int().positive(),
      text: z.string(),
    }),
  }),
]);
export type CaptureResponse = z.infer<typeof captureResponseSchema>;
export type CaptureReview = Extract<CaptureResponse, { outcome: "review" }>["review"];

export const manifestItemSchema = bookmarkMutationItemSchema.extend({
  narration: readyNarrationSummarySchema.nullable(),
});

export const syncRevisionResponseSchema = z.object({
  revision: z.number().int().nonnegative(),
  changes: z.object({
    since: z.number().int().nonnegative(),
    items: z.array(manifestItemSchema).max(MANIFEST_MAX_LIMIT),
    removed: z.array(z.string().uuid()).max(MANIFEST_MAX_LIMIT),
  }).optional(),
});

export const manifestResponseSchema = z.object({
  items: z.array(manifestItemSchema).max(MANIFEST_MAX_LIMIT),
  next_cursor: z.string().nullable(),
  revision: z.number().int().nonnegative().optional(),
});

export const manifestBatchResponseSchema = manifestResponseSchema.extend({
  items: z.array(manifestItemSchema).max(MANIFEST_BATCH_LIMIT),
});

export const bookmarkShareSchema = z.object({
  enabled: z.boolean(),
  share_url: z.string().url().nullable(),
  created_at: z.string().nullable(),
});

export const bookmarkShareResponseSchema = z.object({
  item: bookmarkShareSchema,
});

export const publicShareArticleSchema = z.object({
  article_id: z.string().uuid(),
  title: z.string(),
  url: z.string().url(),
  image_url: z.string().url().nullable(),
  site_name: z.string().nullable(),
  author: z.string().nullable(),
  published_date: z.string().nullable(),
  preview: z.boolean().optional(),
  word_count: z.number().int().nonnegative(),
});

export const publicShareArticleResponseSchema = z.object({
  item: publicShareArticleSchema,
});

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean().optional(),
  }),
});

export const watchSchema = z.object({
  position: z.number().int().min(0).max(604800),
  duration: z.number().int().min(0).max(604800),
  watched: z.boolean(),
});
export const checkpointSchema = watchSchema.extend({sequence:z.number().int().nonnegative()});
export type Checkpoint = z.infer<typeof checkpointSchema>;
export const watchChangesSchema = z.object({
  items:z.array(checkpointSchema.extend({bookmark_id:z.string()})).max(100),
});
export const watchResultSchema=z.object({applied:z.boolean(),state:checkpointSchema});

export const transferRecordSchema = z.object({
  watch: watchSchema.optional(),
  version: z.literal(1),
  url: z.string().url().max(8192),
  title: z.string().trim().min(1).max(ARTICLE_TITLE_MAX_CHARS),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  article: z
    .object({
      title: z.string().max(ARTICLE_TITLE_MAX_CHARS),
      author: z.string().max(ARTICLE_AUTHOR_MAX_CHARS).nullable(),
      published_date: z.string().max(ARTICLE_PUBLISHED_DATE_MAX_CHARS).nullable(),
      updated_at: z.iso.datetime(),
      preview: z.boolean(),
      html: z.string().min(1).max(ARTICLE_CONTENT_MAX_BYTES),
    })
    .nullable(),
});
export type TransferRecord = z.infer<typeof transferRecordSchema>;
export const importResponseSchema = z.object({ created: z.boolean() });

export const publishRequestSchema = z.object({ article_id: z.string().uuid() });

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(512),
  client_name: z.string().trim().min(1).max(80),
});

export const meResponseSchema = z.object({ user: userSchema, token_info: tokenItemSchema });
export const loginResponseSchema = meResponseSchema.extend({ token: z.string() });

export const tokenListResponseSchema = z.object({
  items: z.array(tokenItemSchema),
});

export const createTokenRequestSchema = z.object({
  kind: z.enum(["read", "save"]),
  name: z.string().trim().min(1).max(80),
});

export const createTokenResponseSchema = z.object({
  item: tokenItemSchema,
  token: z.string(),
});

export const bookmarkResponseSchema = z.object({
  item: bookmarkSchema,
});

export const createBookmarkRequestSchema = z.object({
  url: z.string().min(1).max(8192),
  title: z.string().trim().min(1).max(ARTICLE_TITLE_MAX_CHARS).optional(),
  image_url: z.string().url().max(8192).optional(),
  site_name: z.string().trim().min(1).max(ARTICLE_SITE_NAME_MAX_CHARS).optional(),
  saved_via: savedViaSchema,
});

export const updateBookmarkTitleRequestSchema = z.object({
  title: z.string().trim().min(1).max(300),
});

export const changePasswordRequestSchema = z.object({
  current_password: z.string().min(1),
  new_password: newPasswordSchema,
});

export type SavedVia = z.infer<typeof savedViaSchema>;
export type InternalTitleSource = z.infer<typeof internalTitleSourceSchema>;
export type User = z.infer<typeof userSchema>;
export type TokenItem = z.infer<typeof tokenItemSchema>;
export type Bookmark = z.infer<typeof bookmarkSchema>;
export type ExtractionStatus = z.infer<typeof extractionStatusSchema>;
export type ArticleFailureCode = z.infer<typeof articleFailureCodeSchema>;
export type ArticleMetadata = z.infer<typeof articleMetadataSchema>;
export type Narration = z.infer<typeof narrationSchema>;
export type NarrationResponse = z.infer<typeof narrationResponseSchema>;
export type ReadyNarrationSummary = z.infer<typeof readyNarrationSummarySchema>;
export type BookmarkMutationItem = z.infer<typeof bookmarkMutationItemSchema>;
export type BookmarkSaveResponse = z.infer<typeof bookmarkSaveResponseSchema>;
export type BookmarkMutationResponse = z.infer<typeof bookmarkMutationResponseSchema>;
export type SyncRevisionResponse = z.infer<typeof syncRevisionResponseSchema>;
export type ManifestItem = z.infer<typeof manifestItemSchema>;
export type ManifestResponse = z.infer<typeof manifestResponseSchema>;
export type BookmarkShare = z.infer<typeof bookmarkShareSchema>;
export type PublicShareArticle = z.infer<typeof publicShareArticleSchema>;
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type LoginResponse = z.infer<typeof loginResponseSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
export type TokenListResponse = z.infer<typeof tokenListResponseSchema>;
export type CreateTokenRequest = z.infer<typeof createTokenRequestSchema>;
export type CreateTokenResponse = z.infer<typeof createTokenResponseSchema>;
export type BookmarkResponse = z.infer<typeof bookmarkResponseSchema>;
export type BookmarkShareResponse = z.infer<typeof bookmarkShareResponseSchema>;
export type PublicShareArticleResponse = z.infer<typeof publicShareArticleResponseSchema>;
export type CreateBookmarkRequest = z.infer<typeof createBookmarkRequestSchema>;
export type UpdateBookmarkTitleRequest = z.infer<typeof updateBookmarkTitleRequestSchema>;
export type ContentSource = z.infer<typeof contentSourceSchema>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
