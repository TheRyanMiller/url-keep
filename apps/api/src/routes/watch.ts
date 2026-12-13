import { Hono } from "hono";
import { checkpointSchema } from "@url-keep/shared";
import { errorResponse, parseJsonBody, type AppEnv } from "../http";
import type { Database } from "../database";

export const watch = new Hono<AppEnv>();

type Row = {
  bookmark_id: string;
  sequence: number;
  position: number;
  duration: number;
  watched: number;
};
const checkpoint = (row: Row) => ({ ...row, watched: !!row.watched });

function latest(db: Database, user: string, id: string) {
  const row = db.get<Row>(
    "SELECT bookmark_id,sequence,position,duration,watched FROM watch_state WHERE user_id=? AND bookmark_id=?",
    user,
    id,
  );
  return row
    ? checkpoint(row)
    : { bookmark_id: id, sequence: 0, position: 0, duration: 0, watched: false };
}
watch.get("/videos/progress", (c) => {
  const after = Number(c.req.query("after") ?? 0);
  if (!Number.isSafeInteger(after) || after < 0)
    return errorResponse("invalid_request", "Invalid cursor", 400);
  const rows = c.env.DB.all<Row>(
    "SELECT bookmark_id,sequence,position,duration,watched FROM watch_state WHERE user_id=? AND sequence>? ORDER BY sequence LIMIT 100",
    c.get("auth").user.id,
    after,
  );
  return c.json({ items: rows.map(checkpoint) });
});
watch.put("/bookmarks/:id/progress", async (c) => {
  const value = await parseJsonBody(c, checkpointSchema);
  if (value instanceof Response) return value;
  const db = c.env.DB;
  const user = c.get("auth").user.id;
  const id = c.req.param("id");
  return db.transaction(() => {
    if (!db.get("SELECT 1 FROM bookmarks WHERE id=? AND user_id=? AND bucket='videos'", id, user))
      return errorResponse("not_found", "Video not found", 404);
    const state = latest(db, user, id);
    if (state.sequence !== value.sequence) return c.json({ applied: false, state });
    const { watched, duration, position } = value;
    db.run(
      "INSERT OR REPLACE INTO watch_state(bookmark_id,user_id,position,duration,watched) VALUES(?,?,?,?,?)",
      id,
      user,
      watched ? 0 : Math.min(position, duration || position),
      duration,
      Number(watched),
    );
    return c.json({ applied: true, state: latest(db, user, id) });
  });
});
