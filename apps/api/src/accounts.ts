import type { ServerContext, UserRecord, AccessTokenRecord } from "./types";
import type { Database } from "./database";
import { makeOpaqueToken, makeId, hashToken, hashPassword, nowIso } from "./utils";

export function allowed(env: ServerContext, key: string, limit: number, seconds = 900) {
  const now = Math.floor(Date.now() / 1000);
  const row = env.DB.get<{ count: number }>(
    `INSERT INTO rate_limits(key,count,reset_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=CASE WHEN reset_at<=? THEN 1 ELSE count+1 END,
    reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
    RETURNING count`,
    hashToken(key, env.TOKEN_PEPPER),
    now + seconds,
    now,
    now,
  );
  return !!row && row.count <= limit;
}

export function issueSetup(db: Database, pepper: string) {
  const code = makeOpaqueToken();
  const result = db.run(
    "UPDATE instance SET setup_hash=? WHERE NOT EXISTS(SELECT 1 FROM users)",
    hashToken(code, pepper),
  );
  if (!result.changes) throw new Error("Already initialized. Use recover with the account email.");
  return code;
}

export function issueCode(db: Database, pepper: string, email: string, kind: "recover" | "invite") {
  const code = makeOpaqueToken();
  const expires_at = new Date(Date.now() + (kind === "recover" ? 1 : 48) * 3600000).toISOString();
  const result = db.run(
    `INSERT INTO account_codes(email,kind,hash,expires_at)
    SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE owner=1) AND EXISTS(SELECT 1 FROM users WHERE email=?)=?
    ON CONFLICT(email) DO UPDATE SET kind=excluded.kind,hash=excluded.hash,expires_at=excluded.expires_at`,
    email,
    kind,
    hashToken(code, pepper),
    expires_at,
    email,
    Number(kind === "recover"),
  );
  return result.changes ? { code, expires_at } : null;
}

export async function redeem(
  env: ServerContext,
  { email, code, password }: { email: string; code: string; password: string },
) {
  const db = env.DB;
  const hash = hashToken(code, env.TOKEN_PEPPER);
  const passwordHash = await hashPassword(password);
  // Each conditional write consumes its own code by trigger in the same transaction.
  const now = nowIso();
  const results = db.batch([
    [
      `INSERT INTO users(id,email,password_hash,created_at,owner)
      SELECT ?,?,?,?,1 FROM instance WHERE NOT EXISTS(SELECT 1 FROM users) AND setup_hash=?`,
      makeId(),
      email,
      passwordHash,
      now,
      hash,
    ],
    [
      `INSERT INTO users(id,email,password_hash,created_at)
      SELECT ?,email,?,? FROM account_codes WHERE kind='invite' AND email=? AND hash=? AND expires_at>?`,
      makeId(),
      passwordHash,
      now,
      email,
      hash,
      now,
    ],
    [
      `UPDATE users SET password_hash=? WHERE email=? AND EXISTS(
      SELECT 1 FROM account_codes WHERE kind='recover' AND email=? AND hash=? AND expires_at>?)`,
      passwordHash,
      email,
      email,
      hash,
      now,
    ],
  ]);
  return results.some((result) => result.changes > 0);
}

export function newToken(
  user: UserRecord,
  name: string,
  kind: AccessTokenRecord["kind"],
  pepper: string,
) {
  const token = makeOpaqueToken();
  const record: AccessTokenRecord = {
    id: makeId(),
    userId: user.id,
    name,
    kind,
    tokenHash: hashToken(token, pepper),
    createdAt: nowIso(),
    lastUsedAt: null,
    revokedAt: null,
    expiresAt: new Date(Date.now() + 86400000 * (kind === "web" ? 30 : 90)).toISOString(),
  };
  return { token, record };
}
export function describeToken(item: AccessTokenRecord, current: string) {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    created_at: item.createdAt,
    expires_at: item.expiresAt,
    last_used_at: item.lastUsedAt,
    current: item.id === current,
  };
}
export function describeUser(user: UserRecord) {
  return { id: user.id, email: user.email, owner: !!user.owner };
}
