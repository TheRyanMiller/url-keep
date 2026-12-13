import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { Database, verifyDatabase } from "./database";
import * as assets from "./node/assets";

function library() {
  const dir = mkdtempSync(join(tmpdir(), "url-keep-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "keep.sqlite");
}

// Test future schema changes without shipping a second schema or fixtures.
function simulateUpgrade(statement: string) {
  const names = assets.migrations();
  const read = assets.sql;
  const next = "9998_test.sql";
  vi.spyOn(assets, "migrations").mockReturnValue([...names, next]);
  vi.spyOn(assets, "sql").mockImplementation((name) =>
    name === "migrations/" + next ? statement : read(name),
  );
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
}

it("applies each upgrade once and keeps accounts and instance identity", () => {
  const file = library();
  const original = new Database(file);
  original.run(
    "INSERT INTO users(id,email,password_hash,created_at,owner) VALUES('owner','owner@example.org','unused','now',1)",
  );
  const identity = original.get("SELECT id,epoch FROM instance");
  simulateUpgrade("CREATE TABLE upgrade_test(id TEXT)");
  expect(() => verifyDatabase(original.connection)).toThrow(/Pending migrations/);
  original.close();
  for (let i = 0; i < 2; i++) {
    const db = new Database(file);
    try {
      verifyDatabase(db.connection);
      expect(db.get("SELECT id,epoch FROM instance")).toEqual(identity);
      expect(db.get("SELECT id FROM users WHERE owner=1")).toEqual({ id: "owner" });
      expect(db.all("SELECT * FROM upgrade_test")).toEqual([]);
    } finally {
      db.close();
    }
  }
});

it("rolls a failed upgrade back without recording or partially applying it", () => {
  const file = library();
  const db = new Database(file);
  const before = db.all("SELECT * FROM migrations");
  db.close();
  simulateUpgrade("CREATE TABLE upgrade_test(id TEXT); CREATE TABLE users(id TEXT)");
  expect(() => new Database(file)).toThrow(/already exists/);
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    expect(check.prepare("SELECT * FROM migrations").all()).toEqual(before);
    expect(
      check.prepare("SELECT 1 FROM sqlite_schema WHERE name='upgrade_test'").get(),
    ).toBeUndefined();
  } finally {
    check.close();
  }
});

it("refuses an unknown migration history", () => {
  const file = library();
  const db = new Database(file);
  db.run("INSERT INTO migrations VALUES('9999_future.sql')");
  db.close();
  expect(() => new Database(file)).toThrow(/migration history/);
});

it("leaves unrelated database files alone", () => {
  const file = library();
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE unrelated(value TEXT)");
  db.close();
  expect(() => new Database(file)).toThrow(/not a URL Keep library/);
});
