import type { Context } from "hono";
import type { ServerContext, AuthContext } from "./types";
import type { Store } from "./store";
export type AppEnv = {
  Bindings: ServerContext;
  Variables: {
    store: Store;
    auth: AuthContext;
  };
};

export function errorResponse(
  code: string,
  message: string,
  status: number,
  retryable?: boolean,
): Response {
  return Response.json(
    {
      error: {
        code,
        message,
        ...(retryable === undefined ? {} : { retryable }),
      },
    },
    { status },
  );
}

export function parseBearerToken(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  const [scheme, token] = value.split(/\s+/, 2);
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }
  return token;
}

export async function parseJsonBody<T>(
  c: Context<AppEnv>,
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  maxBytes = 64 * 1024,
): Promise<T | Response> {
  const raw = await readTextBodyWithLimit(c, maxBytes);
  if (raw instanceof Response) return raw;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse("invalid_request", "Invalid JSON body", 400);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return errorResponse("invalid_request", "Invalid request body", 400);
  }

  return parsed.data;
}

export async function readTextBodyWithLimit(
  c: Context<AppEnv>,
  maxBytes: number,
): Promise<string | Response> {
  const body = c.req.raw.body;
  if (!body) return errorResponse("invalid_request", "Request body is required", 400);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    byteLength += value.byteLength;
    if (byteLength > maxBytes) {
      await reader.cancel();
      return errorResponse("payload_too_large", `Request body exceeds ${maxBytes} bytes`, 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
