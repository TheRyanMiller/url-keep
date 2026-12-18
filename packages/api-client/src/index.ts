import {
  instanceSchema,
  xThreadSchema,
  type XThread,
  watchChangesSchema,
  watchResultSchema,
  type Checkpoint,
  codeSchema,
  importResponseSchema,
  type Instance,
  type TransferRecord,
  bookmarkMutationResponseSchema,
  bookmarkSaveResponseSchema,
  captureResponseSchema,
  type CaptureResponse,
  bookmarkShareResponseSchema,
  bookmarkResponseSchema,
  changePasswordRequestSchema,
  createBookmarkRequestSchema,
  createTokenRequestSchema,
  createTokenResponseSchema,
  errorResponseSchema,
  loginRequestSchema,
  loginResponseSchema,
  manifestResponseSchema,
  manifestBatchResponseSchema,
  MANIFEST_BATCH_LIMIT,
  meResponseSchema,
  narrationResponseSchema,
  syncRevisionResponseSchema,
  publicShareArticleResponseSchema,
  tokenListResponseSchema,
  updateBookmarkTitleRequestSchema,
  type BookmarkMutationResponse,
  type BookmarkSaveResponse,
  type BookmarkShareResponse,
  type BookmarkResponse,
  type ChangePasswordRequest,
  type CreateBookmarkRequest,
  type CreateTokenRequest,
  type CreateTokenResponse,
  type LoginRequest,
  type LoginResponse,
  type ManifestResponse,
  type MeResponse,
  type NarrationResponse,
  type SyncRevisionResponse,
  type PublicShareArticleResponse,
  type TokenListResponse,
  type UpdateBookmarkTitleRequest,
} from "@url-keep/shared";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function describeUnknownError(caught: unknown, fallback: string): string {
  if (caught instanceof Error && caught.message) {
    return caught.message;
  }

  return fallback;
}

function describeSchemaError(caught: unknown, fallback: string): string {
  if (
    caught &&
    typeof caught === "object" &&
    "issues" in caught &&
    Array.isArray((caught as { issues: unknown[] }).issues)
  ) {
    const issues = (
      caught as {
        issues: Array<{ path?: Array<string | number>; message?: string }>;
      }
    ).issues;
    const first = issues[0];
    if (first) {
      const path =
        Array.isArray(first.path) && first.path.length > 0 ? `${first.path.join(".")}: ` : "";
      return `${fallback}: ${path}${first.message ?? "invalid payload"}`;
    }
  }

  return describeUnknownError(caught, fallback);
}

type ClientOptions = {
  baseUrl: string;
  browser?: boolean;
  userId?: string;
  signal?: AbortSignal;
  getToken?: () => string | null;
  onUnauthorized?: () => void;
};

type RequestOptions<T = unknown> = {
  method?: string;
  body?: unknown;
  rawBody?: BodyInit;
  headers?: HeadersInit;
  token?: string | null;
  signal?: AbortSignal;
  cache?: RequestCache;
  schema?: { parse: (value: unknown) => T };
};

async function readResponseText(response: Response) {
  try {
    return await response.text();
  } catch {
    throw new ApiError(0, "network_error", "Lost connection while reading the response");
  }
}

export class UrlKeepClient {
  private readonly baseUrl: string;
  private readonly getToken?: () => string | null;
  private readonly onUnauthorized?: () => void;

  constructor(private readonly options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.getToken = options.getToken;
    this.onUnauthorized = options.onUnauthorized;
  }

  async instance(): Promise<Instance> {
    try {
      return await this.request("/instance", {
        token: null,
        cache: "no-store",
        schema: instanceSchema,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) throw error;
      throw new ApiError(400, "incompatible", "This server does not support URL Keep protocol 1.");
    }
  }
  async webLogin(input: LoginRequest) {
    return this.request("/auth/session", {
      body: loginRequestSchema.parse(input),
      method: "POST",
      token: null,
      schema: meResponseSchema,
    });
  }
  async redeem(email: string, password: string, code: string) {
    await this.request("/auth/redeem", {
      body: { email, password, code },
      method: "POST",
      token: null,
    });
  }
  async issueCode(email: string, kind: "invite" | "recover") {
    return this.request("/admin/codes", { body: { email, kind }, method: "POST", schema: codeSchema });
  }
  async deleteAccount(password: string) {
    await this.request("/account", { body: { password }, method: "DELETE" });
  }
  async importRecord(record: TransferRecord) {
    return this.request("/account/import", {
      body: record,
      method: "POST",
      schema: importResponseSchema,
    });
  }
  async health(signal?: AbortSignal): Promise<{ ok: boolean }> {
    return this.request("/health", undefined, signal);
  }

  async login(input: LoginRequest): Promise<LoginResponse> {
    const body = loginRequestSchema.parse(input);
    return this.request("/auth/login", {
      method: "POST",
      body,
      token: null,
      schema: loginResponseSchema,
    });
  }

  async logout(): Promise<void> {
    await this.request("/auth/logout", { method: "POST" });
  }

  async me(): Promise<MeResponse> {
    return this.request("/auth/me", { schema: meResponseSchema });
  }

  async listTokens(): Promise<TokenListResponse> {
    return this.request("/tokens", { schema: tokenListResponseSchema });
  }

  async createToken(input: CreateTokenRequest): Promise<CreateTokenResponse> {
    const body = createTokenRequestSchema.parse(input);
    return this.request("/tokens", {
      method: "POST",
      body,
      schema: createTokenResponseSchema,
    });
  }

  async revokeToken(id: string): Promise<void> {
    await this.request(`/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  async getBookmarkByUrl(url: string): Promise<BookmarkResponse> {
    const search = new URLSearchParams({ url });
    return this.request(`/bookmarks/by-url?${search.toString()}`, {
      schema: bookmarkResponseSchema,
    });
  }

  async saveBookmark(input: CreateBookmarkRequest): Promise<BookmarkSaveResponse> {
    const body = createBookmarkRequestSchema.parse(input);
    return this.request("/bookmarks", {
      method: "POST",
      body,
      schema: bookmarkSaveResponseSchema,
    });
  }

  async updateBookmarkTitle(
    id: string,
    input: UpdateBookmarkTitleRequest,
    updated?: string,
  ): Promise<BookmarkMutationResponse> {
    const body = updateBookmarkTitleRequestSchema.parse(input);
    return this.request(`/bookmarks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: updated ? { "X-URL-Keep-Updated": updated } : undefined,
      body,
      schema: bookmarkMutationResponseSchema,
    });
  }

  async extractBookmark(id: string, force = false): Promise<BookmarkMutationResponse> {
    const search = new URLSearchParams();
    if (force) {
      search.set("force", "true");
    }

    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    return this.request(`/bookmarks/${encodeURIComponent(id)}/extract${suffix}`, {
      method: "POST",
      schema: bookmarkMutationResponseSchema,
    });
  }

  async getBookmarkShare(id: string): Promise<BookmarkShareResponse> {
    return this.request(`/bookmarks/${encodeURIComponent(id)}/share`, {
      schema: bookmarkShareResponseSchema,
    });
  }

  async enableBookmarkShare(id: string, articleId: string): Promise<BookmarkShareResponse> {
    return this.request(`/bookmarks/${encodeURIComponent(id)}/share`, {
      method: "PUT",
      body: { article_id: articleId },
      schema: bookmarkShareResponseSchema,
    });
  }

  async disableBookmarkShare(id: string): Promise<void> {
    await this.request(`/bookmarks/${encodeURIComponent(id)}/share`, {
      method: "DELETE",
    });
  }

  async getPublicShareArticle(token: string): Promise<PublicShareArticleResponse> {
    return this.request(`/public/shares/${encodeURIComponent(token)}`, {
      token: null,
      schema: publicShareArticleResponseSchema,
    });
  }

  watchChanges(after: number) {
    return this.request("/videos/progress?after=" + after, { schema: watchChangesSchema });
  }

  saveWatch(id: string, body: Checkpoint) {
    return this.request("/bookmarks/" + encodeURIComponent(id) + "/progress", {
      method: "PUT", body, schema: watchResultSchema,
    });
  }

  async getSyncRevision(since?: number): Promise<SyncRevisionResponse> {
    return this.request("/sync/revision" + (since == null ? "" : "?since=" + since), {
      cache: "no-store",
      schema: syncRevisionResponseSchema,
    });
  }

  async getManifest(cursor?: string, limit?: number): Promise<ManifestResponse> {
    const search = new URLSearchParams();
    if (cursor) search.set("cursor", cursor);
    const batch = cursor && limit === MANIFEST_BATCH_LIMIT;
    if (batch) search.set("batch", "1");
    else if (limit) search.set("limit", String(limit));
    const suffix = search.size > 0 ? `?${search.toString()}` : "";
    return this.request(`/sync/manifest${suffix}`, {
      cache: "no-store",
      schema: batch ? manifestBatchResponseSchema : manifestResponseSchema,
    });
  }

  async refreshX(id: string): Promise<void> {
    await this.request("/bookmarks/" + encodeURIComponent(id) + "/x/refresh", { method: "POST" });
  }

  async getXThread(id: string, version: string): Promise<XThread> {
    return this.request("/bookmarks/" + encodeURIComponent(id) + "/x?version=" + encodeURIComponent(version),
      { schema: xThreadSchema });
  }

  async getArticleBody(articleId: string, signal?: AbortSignal): Promise<string> {
    const response = await this.fetchResponse(`/articles/${encodeURIComponent(articleId)}/body`, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) await this.throwResponseError(response, true);
    return readResponseText(response);
  }

  async getPublicShareBody(token: string, signal?: AbortSignal): Promise<string> {
    const response = await this.fetchResponse(`/public/shares/${encodeURIComponent(token)}/body`, {
      cache: "no-store",
      signal,
      token: null,
    });
    if (!response.ok) await this.throwResponseError(response, false);
    return readResponseText(response);
  }

  async captureBookmark(
    id: string,
    html: string,
    base?: string,
    approval?: string,
  ): Promise<CaptureResponse> {
    return this.request(`/bookmarks/${encodeURIComponent(id)}/capture`, {
      method: "PUT",
      rawBody: html,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...(base && { "X-URL-Keep-Base": base }),
        ...(approval && { "X-URL-Keep-Replace": approval }),
      },
      schema: captureResponseSchema,
    });
  }

  async requestNarration(id: string, signal?: AbortSignal): Promise<NarrationResponse> {
    return this.request(`/bookmarks/${encodeURIComponent(id)}/narration`, {
      method: "PUT",
      schema: narrationResponseSchema,
      signal,
    });
  }

  async getNarration(id: string, signal?: AbortSignal): Promise<NarrationResponse> {
    return this.request(`/bookmarks/${encodeURIComponent(id)}/narration`, {
      cache: "no-store",
      schema: narrationResponseSchema,
      signal,
    });
  }

  async retryNarration(id: string, signal?: AbortSignal): Promise<NarrationResponse> {
    return this.request(`/bookmarks/${encodeURIComponent(id)}/narration/retry`, {
      method: "POST",
      schema: narrationResponseSchema,
      signal,
    });
  }

  async getNarrationAudio(id: string, signal?: AbortSignal): Promise<Response> {
    const response = await this.fetchResponse(`/bookmarks/${encodeURIComponent(id)}/narration/audio`, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) await this.throwResponseError(response, true);
    return response;
  }

  async changePassword(input: ChangePasswordRequest): Promise<void> {
    const body = changePasswordRequestSchema.parse(input);
    await this.request("/auth/password", {
      method: "PATCH",
      body,
    });
  }

  async deleteBookmark(id: string, expected?: { updated: string; article: string | null }): Promise<void> {
    await this.request(`/bookmarks/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: expected ? {
        "X-URL-Keep-Updated": expected.updated,
        "X-URL-Keep-Base": expected.article ?? "none",
      } : undefined,
    });
  }

  private async request<T>(
    path: string,
    options: RequestOptions<T> = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await this.fetchResponse(path, options, signal);
    const token = options.token !== undefined ? options.token : (this.getToken?.() ?? null);

    if (response.status === 204) {
      return undefined as T;
    }

    const rawBody = await readResponseText(response);
    let data: unknown;
    try {
      data = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      const fallback = response.ok
        ? "Invalid JSON response from API"
        : rawBody.trim() || "Invalid response from API";
      throw new ApiError(response.status, "invalid_response", fallback);
    }

    if (!response.ok) {
      if (response.status === 401 && (token || this.options.userId)) this.onUnauthorized?.();
      const parsedError = errorResponseSchema.safeParse(data);
      if (parsedError.success) {
        throw new ApiError(
          response.status,
          parsedError.data.error.code,
          parsedError.data.error.message,
          parsedError.data.error.retryable ?? false,
        );
      }
      throw new ApiError(response.status, "unknown_error", "Unknown API error");
    }

    if (!options.schema) return data as T;
    try {
      return options.schema.parse(data);
    } catch (caught) {
      throw new ApiError(
        response.status,
        "invalid_response",
        describeSchemaError(caught, "Invalid API response"),
      );
    }
  }

  private async fetchResponse(
    path: string,
    options: RequestOptions = {},
    signal?: AbortSignal,
  ): Promise<Response> {
    const token = options.token !== undefined ? options.token : (this.getToken?.() ?? null);
    let response: Response;
    try {
      const headers = new Headers(options.headers);
      if (options.body !== undefined && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      if (this.options.browser) headers.set("X-URL-Keep", "1");
      if (this.options.userId) headers.set("X-URL-Keep-User", this.options.userId);
      const signals = [this.options.signal, options.signal ?? signal].filter(
        (s): s is AbortSignal => !!s,
      );
      // A captive portal or a stalled radio can leave a foreground sync pending for minutes.
      // Bound these small requests without cutting off uploads, long recordings or exports.
      if (this.options.browser && typeof AbortSignal.any === "function" &&
          /^\/(?:instance$|auth\/me$|sync\/|videos\/progress\?|articles\/[^/]+\/body$|bookmarks(?:$|\/[^/]+(?:$|\/x\?|\/progress$)))/.test(path)) {
        signals.push(AbortSignal.timeout(15000));
      }
      if (token) headers.set("Authorization", `Bearer ${token}`);
      response = await fetch(`${this.baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers,
        body:
          options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
        cache: options.cache,
        signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
        credentials: this.options.browser ? "same-origin" : "omit",
        redirect: "error",
      });
    } catch (caught) {
      throw new ApiError(
        0,
        "network_error",
        caught instanceof Error ? caught.message : "Network request failed",
      );
    }
    // A proxy answers for a server that is stopped or restarting. That is no answer from
    // URL Keep, whose own errors are JSON.
    if (
      response.status >= 502 &&
      response.status <= 504 &&
      !response.headers.get("Content-Type")?.includes("json")
    )
      throw new ApiError(0, "network_error", "Server unavailable");
    return response;
  }

  private async throwResponseError(response: Response, authenticated: boolean): Promise<never> {
    if (response.status === 401 && authenticated) this.onUnauthorized?.();
    try {
      const parsed = errorResponseSchema.safeParse(await response.json());
      if (parsed.success) {
        throw new ApiError(
          response.status,
          parsed.data.error.code,
          parsed.data.error.message,
          parsed.data.error.retryable ?? false,
        );
      }
    } catch (caught) {
      if (caught instanceof ApiError) throw caught;
    }
    throw new ApiError(response.status, "unknown_error", "Unknown API error");
  }
}
