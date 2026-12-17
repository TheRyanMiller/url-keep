import { xAddress } from "@url-keep/shared";
import { migrateVideos } from "./video-metadata";
import { migrateCitationMetadata, migrateNarrationHints } from "./narration-text";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { migrations, sql } from "./node/assets";

export type Statement = [sql: string, ...params: SQLInputValue[]];

function pendingMigrations(db: DatabaseSync) {
  const names = migrations();
  const applied = db.prepare("SELECT name FROM migrations ORDER BY name").all();
  if (!names.length || applied.some((row, index) => row.name !== names[index]))
    throw new Error("Unknown or incomplete migration history. Check the URL Keep version.");
  return names.slice(applied.length);
}

export function verifyDatabase(db: DatabaseSync) {
  if (
    db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
    db.prepare("PRAGMA foreign_key_check").get() ||
    !db.prepare("SELECT id FROM instance WHERE singleton=1").get()
  )
    throw new Error("Database integrity check failed");
  if (pendingMigrations(db).length) throw new Error("Pending migrations. Start URL Keep to upgrade.");
}

export class Database {
  readonly connection: DatabaseSync;
  constructor(file: string) {
    this.connection = new DatabaseSync(file);
    try {
      if (
        this.get("SELECT 1 FROM sqlite_schema WHERE type='table'") &&
        !this.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='migrations'")
      )
        throw new Error("This file is not a URL Keep library");
      this.connection.exec(
        "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;",
      );
      this.transaction(() => {
        const db = this.connection;
        db.exec("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)");
        for (const name of pendingMigrations(db)) {
          db.exec(sql("migrations/" + name));
          if (name === "0004_video.sql") migrateVideos(this);
          if (name === "0007_narration_link_hints.sql") migrateNarrationHints(this);
          if (name === "0010_citation_metadata.sql") migrateCitationMetadata(this);
          if (name === "0011_x_threads.sql") {
            const insert = db.prepare("INSERT INTO x_saves(bookmark_id,user_id,post_id,article_ref) VALUES(?,?,?,?)");
            const saved = db.prepare(`SELECT id,user_id,url FROM bookmarks WHERE bucket='reading'
              AND NOT EXISTS(SELECT 1 FROM article_content WHERE bookmark_id=bookmarks.id AND extraction_status='complete')`);
            const accounts = new Set<string>();
            for (const row of saved.iterate()) {
              const address = xAddress(String(row.url));
              if (!address) continue;
              insert.run(row.id, row.user_id, address.id, address.article ? address.id : null);
              accounts.add(String(row.user_id));
              db.prepare("DELETE FROM extraction_jobs WHERE bookmark_id=?").run(row.id);
            }
            for (const user of accounts)
              db.prepare("UPDATE offline_sync_state SET revision=revision+1 WHERE user_id=?").run(user);
          }
          db.prepare("INSERT INTO migrations VALUES (?)").run(name);
        }
        if (db.prepare("PRAGMA foreign_key_check").get())
          throw new Error("Invalid database relationships");
      });
    } catch (error) {
      this.close();
      throw error;
    }
  }
  get<T>(text: string, ...params: SQLInputValue[]) {
    return (this.connection.prepare(text).get(...params) as T | undefined) ?? null;
  }
  all<T>(text: string, ...params: SQLInputValue[]) {
    return this.connection.prepare(text).all(...params) as T[];
  }
  run(text: string, ...params: SQLInputValue[]) {
    return this.connection.prepare(text).run(...params);
  }
  batch(queries: Statement[]) {
    return this.transaction(() => queries.map((query) => this.run(...query)));
  }
  transaction<T>(fn: () => T) {
    const db = this.connection;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.connection.close();
  }
}
