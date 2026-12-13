import { Hono } from "hono";
import { errorResponse, type AppEnv } from "../http";
import {
  authorizedNarrationAudio,
  NarrationDomainError,
  narrationToApi,
  pollBookmarkNarration,
  requestNarration,
  retryNarration,
} from "../narration";
function narrationErrorResponse(caught: unknown): Response {
  if (caught instanceof NarrationDomainError) {
    return errorResponse(caught.code, caught.message, caught.status, caught.retryable);
  }
  return errorResponse("server_error", "Narration request failed", 500);
}

export const narration = new Hono<AppEnv>();
narration.put("/bookmarks/:id/narration", async (c) => {
  const { user } = c.get("auth");
  try {
    const result = await requestNarration(c.env, user.id, c.req.param("id"));
    c.header("Cache-Control", "no-store");
    return c.json(
      { item: narrationToApi(result.narration) },
      result.narration.status === "pending" ? 202 : 200,
    );
  } catch (caught) {
    return narrationErrorResponse(caught);
  }
});

narration.get("/bookmarks/:id/narration", async (c) => {
  const { user } = c.get("auth");
  try {
    const narration = await pollBookmarkNarration(c.env, user.id, c.req.param("id"));
    c.header("Cache-Control", "no-store");
    return c.json({ item: narrationToApi(narration) }, narration.status === "pending" ? 202 : 200);
  } catch (caught) {
    return narrationErrorResponse(caught);
  }
});

narration.post("/bookmarks/:id/narration/retry", async (c) => {
  const { user } = c.get("auth");
  try {
    const narration = await retryNarration(c.env, user.id, c.req.param("id"));
    c.header("Cache-Control", "no-store");
    return c.json({ item: narrationToApi(narration) }, narration.status === "pending" ? 202 : 200);
  } catch (caught) {
    return narrationErrorResponse(caught);
  }
});

narration.on(["GET", "HEAD"], "/bookmarks/:id/narration/audio", async (c) => {
  const { user } = c.get("auth");
  try {
    return await authorizedNarrationAudio(
      c.env,
      user.id,
      c.req.param("id"),
      c.req.raw.headers,
      c.req.method as "GET" | "HEAD",
    );
  } catch (caught) {
    return narrationErrorResponse(caught);
  }
});
