import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { transferRecordSchema } from "@url-keep/shared";

const links = `SELECT url,title,created_at FROM bookmarks
  WHERE user_id=? ORDER BY created_at DESC,id DESC`;
const articles = `SELECT b.url,b.title,b.created_at,b.updated_at,w.position,w.duration,w.watched,
  a.title AS article_title,a.content_html,a.author,a.published_date,a.preview,
  a.updated_at AS article_updated
  FROM bookmarks b LEFT JOIN article_content a
    ON a.bookmark_id=b.id AND a.user_id=b.user_id AND a.extraction_status='complete'
  LEFT JOIN watch_state w ON w.bookmark_id=b.id AND w.user_id=b.user_id
  WHERE b.user_id=? ORDER BY b.created_at DESC,b.id DESC`;

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function* records(db: DatabaseSync, user: string, html: boolean) {
  const rows = db.prepare(html ? links : articles).iterate(user);
  if (html)
    yield '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>URL Keep</TITLE>\n<H1>URL Keep</H1>\n<DL><p>\n';
  for (const row of rows) {
    const { url, title, created_at, updated_at } = row;
    if (html) {
      yield `<DT><A HREF="${escape(String(url))}" ADD_DATE="${Math.floor(Date.parse(String(created_at)) / 1000)}">${escape(String(title))}</A>\n`;
    } else {
      const article =
        row.content_html === null
          ? null
          : {
              title: row.article_title,
              html: row.content_html,
              author: row.author,
              published_date: row.published_date,
              preview: !!row.preview,
              updated_at: row.article_updated,
            };
      yield (
        JSON.stringify(
          transferRecordSchema.parse({ version: 1, url, title, created_at, updated_at, article,
            watch: row.position === null ? undefined : {
              position: row.position, duration: row.duration, watched: !!row.watched,
            },
          }),
        ) + "\n"
      );
    }
  }
  if (html) yield "</DL><p>\n";
}

// A WAL reader pins a snapshot while writers continue. Bound the number and
// lifetime of these readers, including clients that stop draining their socket.
const active = new Set<string>();
export function streamLibrary(source: DatabaseSync, user: string, html: boolean, signal: AbortSignal) {
  if (active.has(user) || active.size >= 4) return null;
  const file = source.location();
  if (!file) throw new Error("Export requires a file-backed library");
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = records(db, user, html);
  active.add(user);
  let closed = false;
  let timer: NodeJS.Timeout;
  let abort: () => void;
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    active.delete(user);
    try {
      rows.return();
    } finally {
      db.close();
    }
  }
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        abort = () => {
          close();
          controller.close();
        };
        timer = setTimeout(() => {
          close();
          controller.error(new Error("Library export timed out"));
        }, 15 * 60_000).unref();
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        try {
          // Establish the read transaction before returning headers.
          db.exec("BEGIN; SELECT 1 FROM instance");
        } catch (error) {
          close();
          throw error;
        }
      },
      async pull(controller) {
        await setImmediate();
        if (closed) return;
        try {
          const row = rows.next();
          if (row.done) {
            close();
            controller.close();
          } else controller.enqueue(Buffer.from(row.value));
        } catch {
          close();
          throw new Error("Unable to export a library record");
        }
      },
      cancel: close,
    },
    { highWaterMark: 0 },
  );
}
