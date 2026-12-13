import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { onTestFinished } from "vitest";
import { Store } from "./store";
import { Database } from "./database";

export function testDatabase(seed = true) {
  const dir = mkdtempSync(join(tmpdir(), "url-keep-test-"));
  const db = new Database(join(dir, "library.sqlite"));
  onTestFinished(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  if (seed)
    db.run(
      "INSERT INTO users(id,email,password_hash,created_at) VALUES ('user-1', 'test@example.com', 'unused', '2026-01-01')",
    );
  return new Store(db);
}
