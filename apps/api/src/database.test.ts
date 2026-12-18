import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { Database, verifyDatabase } from "./database";

function library() {
  const dir = mkdtempSync(join(tmpdir(), "url-keep-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "keep.sqlite");
}

it("initializes an empty library once and preserves the owner and instance on restart", () => {
  const file = library();
  const original = new Database(file);
  original.run(
    "INSERT INTO users(id,email,password_hash,created_at,owner) VALUES('owner','owner@example.org','unused','now',1)",
  );
  const identity = original.get("SELECT id,epoch FROM instance");
  original.close();
  const db = new Database(file);
  try {
    verifyDatabase(db.connection);
    expect(db.get("SELECT id,epoch FROM instance")).toEqual(identity);
    expect(db.get("SELECT id FROM users WHERE owner=1")).toEqual({ id: "owner" });
  } finally {
    db.close();
  }
});

it.each([0, 1, 2])("refuses an unsupported format (%i) without modifying it", (version) => {
  const file = library();
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE existing(value TEXT); PRAGMA user_version=${version}`);
  expect(() => verifyDatabase(db)).toThrow(/Unsupported database format/);
  db.close();
  const before = readFileSync(file);
  expect(() => new Database(file)).toThrow(/fresh DATA_DIR/);
  expect(readFileSync(file)).toEqual(before);
});
