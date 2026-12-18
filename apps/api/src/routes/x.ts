import { Hono } from "hono";
import { compress } from "hono/compress";
import { errorResponse, type AppEnv } from "../http";
import { queueX, threadBody } from "../x/storage";

export const xRoutes = new Hono<AppEnv>();
const missing = () => errorResponse("not_found", "No saved X post found", 404);
const disabled = () => errorResponse("disabled", "Thread lookup is off on this server", 404);

xRoutes.post("/bookmarks/:id/x/refresh", (c) => {
  if (c.env.X_THREADS !== "true") return disabled();
  const user = c.get("auth").user.id;
  const id = c.req.param("id");
  if (!c.env.DB.get("SELECT 1 FROM x_saves WHERE user_id=? AND bookmark_id=?", user, id))
    return missing();
  queueX(c.env.DB, user, id);
  return c.json({ queued: true }, 202);
});

xRoutes.get("/bookmarks/:id/x", compress(), (c) => {
  if (c.env.X_THREADS !== "true") return disabled();
  const thread = threadBody(c.env.DB, c.get("auth").user.id, c.req.param("id"));
  if (!thread) return missing();
  if (c.req.query("version") && thread.version !== c.req.query("version"))
    return errorResponse("changed", "Refresh your library to read this version", 409);
  c.header("Content-Type", "application/json; charset=utf-8");
  c.header("Cache-Control", "private, no-store");
  return c.body(thread.body);
});
