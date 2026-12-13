import { Hono } from "hono";
import { downloadRequestSchema } from "@url-keep/shared";
import { allowed } from "../accounts";
import { type AppEnv, errorResponse, parseJsonBody } from "../http";

export const downloads = new Hono<AppEnv>();
const missing = () => errorResponse("not_found", "Download unavailable", 404);
downloads.post("/bookmarks/:id/download", async (c) => {
  const input = await parseJsonBody(c, downloadRequestSchema);
  if (input instanceof Response) return input;
  const { user, token } = c.get("auth");
  const video = c.get("store").getBookmarkById(user.id, c.req.param("id"));
  if (!video || !c.env.DOWNLOADS) return missing();
  if (!allowed(c.env, "video:" + user.id, 30, 3600))
    return errorResponse("rate_limited", "Try again later", 429);
  const result = c.env.DOWNLOADS.start(video, token.id, input.quality, input.available);
  if (result === "disabled") return missing();
  if (result === "busy") return errorResponse("busy", "Another video is being prepared", 409);
  if (result === "capacity") return errorResponse("capacity", "Server storage is full", 409);
  return c.json(result, 202);
});
downloads.on(["GET", "HEAD", "DELETE"], ["/downloads/:id", "/downloads/:id/file"], async (c) => {
  const { user, token } = c.get("auth");
  const manager = c.env.DOWNLOADS;
  const job = manager?.get(c.req.param("id"), user.id, token.id);
  if (!manager || !job) return missing();
  if (c.req.method === "DELETE" || !c.get("store").getBookmarkById(user.id, job.bookmark)) {
    await manager.remove(job);
    return c.req.method === "DELETE" ? c.body(null, 204) : missing();
  }
  if (c.req.path.endsWith("/file"))
    return manager.stream(job, c.req.header("Range"), c.req.method === "HEAD");
  return c.json(job.status);
});
