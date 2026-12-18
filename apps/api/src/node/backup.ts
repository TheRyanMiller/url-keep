import { backup, DatabaseSync } from "node:sqlite";
import { createWriteStream, existsSync, linkSync, mkdirSync, unlinkSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { dirname } from "node:path";
import { databaseFile, settings } from "./runtime";
import { sql } from "./assets";
import { checkSchema, Database, verifyDatabase } from "../database";
import { makeId } from "../utils";

export function openLibrary(file: string) {
  if (!existsSync(file)) throw new Error("No library at " + file);
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    checkSchema(source);
    return source;
  } catch (error) {
    source.close();
    throw error;
  }
}

// Snapshot through SQLite so committed changes in the WAL are included.
// Publish the verified copy atomically, without replacing an existing file.
export async function snapshot(file: string, restore: boolean) {
  const destination = restore ? databaseFile : file;
  if (["", "-wal", "-shm", "-journal"].some((suffix) => existsSync(destination + suffix)))
    throw new Error("Destination already exists. Choose a new file or a fresh data directory.");
  const staging = destination + "." + makeId() + ".tmp";
  // The host can read its private backup even when the container's UID can't.
  // SQLite needs a seekable input, so spool it beside the destination, privately.
  const input = restore && file === "-" ? staging + ".sqlite" : null;
  let source: DatabaseSync | undefined;
  try {
    if (input) {
      if (process.stdin.isTTY) throw new Error("Pipe a SQLite backup to restore - or specify its filename.");
      mkdirSync(dirname(destination), { recursive: true });
      await pipeline(process.stdin, createWriteStream(input, { flags: "wx", mode: 0o600 }));
    }
    source = openLibrary(restore ? input ?? file : databaseFile);
    if (restore && !input) mkdirSync(dirname(destination), { recursive: true });
    await backup(source, staging);
    if (restore) {
      const db = new Database(staging);
      try {
        db.connection.exec("BEGIN IMMEDIATE;" + sql("restore.sql") + "COMMIT;");
      } finally {
        db.close();
      }
    }
    const copy = new DatabaseSync(staging);
    try {
      verifyDatabase(copy);
      copy.exec("PRAGMA journal_mode=DELETE");
    } finally {
      copy.close();
    }
    if (restore) settings(true);
    linkSync(staging, destination);
  } finally {
    source?.close();
    if (input && existsSync(input)) unlinkSync(input);
    if (existsSync(staging)) unlinkSync(staging);
  }
}
