import { Hono } from "hono";
import { xPreferenceSchema } from "@url-keep/shared";
import { z } from "zod";
import { errorResponse, parseJsonBody, type AppEnv } from "../http";
import { preferences, queueX, setPreference, threadBody } from "../x/storage";

export const xRoutes = new Hono<AppEnv>();
const preference = xPreferenceSchema.extend({ bookmark_id: z.string().uuid().optional() });
const missing = () => errorResponse("not_found", "No saved X post found", 404);
const disabled = () => errorResponse("disabled", "Thread lookup is off on this server", 404);

xRoutes.get("/x/preferences", (c) => {
  if (c.env.X_THREADS !== "true") return disabled();
  return c.json({ enabled: preferences(c.env.DB, c.get("auth").user.id) });
});

xRoutes.put("/x/preferences", async (c) => {
  const input = await parseJsonBody(c, preference);
  if (input instanceof Response) return input;
  if (input.enabled && c.env.X_THREADS !== "true") return disabled();
  const user = c.get("auth").user.id;
  if (
    input.bookmark_id &&
    !c.env.DB.get("SELECT 1 FROM x_saves WHERE user_id=? AND bookmark_id=?", user, input.bookmark_id)
  )
    return missing();
  setPreference(c.env.DB, user, input.enabled, input.bookmark_id);
  return c.json({ enabled: input.enabled });
});

xRoutes.post("/bookmarks/:id/x/refresh", (c) => {
  if (c.env.X_THREADS !== "true") return disabled();
  const user = c.get("auth").user.id;
  if (!preferences(c.env.DB, user))
    return errorResponse("disabled", "Enable X thread lookup first", 409);
  const id = c.req.param("id");
  if (!c.env.DB.get("SELECT 1 FROM x_saves WHERE user_id=? AND bookmark_id=?", user, id))
    return missing();
  queueX(c.env.DB, user, id);
  return c.json({ queued: true }, 202);
});

xRoutes.get("/bookmarks/:id/x", (c) => {
  if (c.env.X_THREADS !== "true") return disabled();
  const thread = threadBody(c.env.DB, c.get("auth").user.id, c.req.param("id"));
  if (!thread) return missing();
  if (c.req.query("version") && thread.version !== c.req.query("version"))
    return errorResponse("changed", "Refresh your library to read this version", 409);
  c.header("Content-Type", "application/json; charset=utf-8");
  c.header("Cache-Control", "private, no-store");
  return c.body(thread.body);
});
