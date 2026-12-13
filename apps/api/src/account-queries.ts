import type { AccessTokenRecord, AuthContext, UserRecord } from "./types";
import type { Database } from "./database";
type UserRow = { owner: number; id: string; email: string; password_hash: string; created_at: string };

type AccessTokenRow = {
  kind: AccessTokenRecord["kind"];
  expires_at: string;
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

function mapUser(row: UserRow | null): UserRecord | null {
  return row
    ? {
        id: row.id,
        email: row.email,
        passwordHash: row.password_hash,
        owner: !!row.owner,
        createdAt: row.created_at,
      }
    : null;
}

function mapAccessToken(row: AccessTokenRow | null): AccessTokenRecord | null {
  return row
    ? {
        id: row.id,
        userId: row.user_id,
        name: row.name,
        tokenHash: row.token_hash,
        kind: row.kind,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
      }
    : null;
}

export class AccountQueries {
  constructor(readonly db: Database) {}
  getUserByEmail(email: string): UserRecord | null {
    const row = this.db.get<UserRow>(
      "SELECT id, owner, email, password_hash, created_at FROM users WHERE email = ? LIMIT 1",
      email,
    );
    return mapUser(row ?? null);
  }

  insertUser(user: UserRecord): void {
    this.db.run(
      "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
      user.id,
      user.email,
      user.passwordHash,
      user.createdAt,
    );
  }

  getAuthByTokenHash(tokenHash: string): AuthContext | null {
    const row = this.db.get<{
      token_id: string;
      kind: AccessTokenRecord["kind"];
      expires_at: string;
      owner: number;
      user_id: string;
      token_name: string;
      token_hash: string;
      token_created_at: string;
      last_used_at: string | null;
      revoked_at: string | null;
      email: string;
      password_hash: string;
      user_created_at: string;
    }>(
      `
        SELECT
          t.id AS token_id,t.kind,t.expires_at,u.owner,
          t.user_id,
          t.name AS token_name,
          t.token_hash,
          t.created_at AS token_created_at,
          t.last_used_at,
          t.revoked_at,
          u.email,
          u.password_hash,
          u.created_at AS user_created_at
        FROM access_tokens t
        JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ?
        LIMIT 1
      `,
      tokenHash,
    );
    if (!row) return null;
    return {
      token: {
        id: row.token_id,
        userId: row.user_id,
        name: row.token_name,
        tokenHash: row.token_hash,
        kind: row.kind,
        expiresAt: row.expires_at,
        createdAt: row.token_created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
      },
      user: {
        id: row.user_id,
        email: row.email,
        passwordHash: row.password_hash,
        owner: !!row.owner,
        createdAt: row.user_created_at,
      },
    };
  }

  getAccessTokenById(userId: string, tokenId: string): AccessTokenRecord | null {
    const row = this.db.get<AccessTokenRow>(
      "SELECT id, user_id, name, token_hash, created_at, last_used_at, revoked_at,kind,expires_at FROM access_tokens WHERE id = ? AND user_id = ? LIMIT 1",
      tokenId,
      userId,
    );
    return mapAccessToken(row ?? null);
  }

  listAccessTokens(userId: string): AccessTokenRecord[] {
    const result = this.db.all<AccessTokenRow>(
      "SELECT id, user_id, name, token_hash, created_at, last_used_at, revoked_at,kind,expires_at FROM access_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
      userId,
      new Date().toISOString(),
    );

    return result.map((row) => mapAccessToken(row)!).filter(Boolean);
  }

  insertAccessToken(token: AccessTokenRecord, hash: string) {
    const result = this.db.run(
      "INSERT INTO access_tokens (id, user_id, name, token_hash, created_at, last_used_at, revoked_at,kind,expires_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? FROM users WHERE id=? AND password_hash=?",
      token.id,
      token.userId,
      token.name,
      token.tokenHash,
      token.createdAt,
      token.lastUsedAt,
      token.revokedAt,
      token.kind,
      token.expiresAt,
      token.userId,
      hash,
    );
    return result.changes > 0;
  }

  updateAccessTokenLastUsed(tokenId: string, lastUsedAt: string): void {
    this.db.run("UPDATE access_tokens SET last_used_at = ? WHERE id = ?", lastUsedAt, tokenId);
  }

  revokeAccessToken(tokenId: string, revokedAt: string): void {
    this.db.run("UPDATE access_tokens SET revoked_at = ? WHERE id = ?", revokedAt, tokenId);
  }
}
