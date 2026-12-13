import { backup, DatabaseSync } from "node:sqlite";
import { existsSync, linkSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { databaseFile, settings } from "./runtime";
import { sql } from "./assets";
import { Database, verifyDatabase } from "../database";
import { makeId } from "../utils";

export function openLibrary(file: string) {
  if (!existsSync(file)) throw new Error("No library at " + file);
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    if (!source.prepare("SELECT id FROM instance WHERE singleton=1").get())
      throw new Error("Missing URL Keep instance");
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
  const source = openLibrary(restore ? file : databaseFile);
  const staging = destination + "." + makeId() + ".tmp";
  try {
    if (restore) mkdirSync(dirname(destination), { recursive: true });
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
    source.close();
    if (existsSync(staging)) unlinkSync(staging);
  }
}
