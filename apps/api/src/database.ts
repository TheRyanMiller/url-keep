import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sql } from "./node/assets";

export type Statement = [sql: string, ...params: SQLInputValue[]];

export function checkSchema(db: DatabaseSync) {
  if (
    db.prepare("PRAGMA user_version").get()?.user_version !== 1 ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='instance'").get()
  )
    throw new Error("Unsupported database format. Start with a fresh DATA_DIR and import your library export.");
  if (!db.prepare("SELECT id FROM instance WHERE singleton=1").get())
    throw new Error("Missing URL Keep instance");
}

export function verifyDatabase(db: DatabaseSync) {
  checkSchema(db);
  if (
    db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
    db.prepare("PRAGMA foreign_key_check").get()
  )
    throw new Error("Database integrity check failed");
}

export class Database {
  readonly connection: DatabaseSync;
  constructor(file: string) {
    this.connection = new DatabaseSync(file);
    try {
      this.connection.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
      this.transaction(() => {
        if (!this.get("SELECT 1 FROM sqlite_schema LIMIT 1") &&
            this.connection.prepare("PRAGMA user_version").get()?.user_version === 0)
          this.connection.exec(sql("schema.sql"));
        checkSchema(this.connection);
      });
      this.connection.exec("PRAGMA journal_mode=WAL");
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
