import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  loginRequestSchema,
  changePasswordRequestSchema,
  createTokenRequestSchema,
  redeemSchema,
  issueCodeSchema,
  confirmPasswordSchema,
} from "@url-keep/shared";
import { errorResponse, parseJsonBody, parseBearerToken, type AppEnv } from "../http";
import { nowIso, hashToken, verifyPassword, hashPassword, shouldRefreshLastUsed } from "../utils";
import { allowed, issueCode, redeem, newToken, describeUser, describeToken } from "../accounts";
import { configuration } from "../instance";

// Limit the cookie to API requests. The reader never sees the credential.
const cookie = "uk_session";
const limited = () => errorResponse("rate_limited", "Too many requests. Please try again later.", 429);
const forbidden = () => errorResponse("forbidden", "Permission denied", 403);
const invalid = () => errorResponse("unauthorized", "Sign in again", 401);
const write = (c: Context<AppEnv>) => !["HEAD", "GET", "OPTIONS"].includes(c.req.method);
function fromReader(c: Context<AppEnv>) {
  return c.req.header("X-URL-Keep") === "1" && c.req.header("Origin") === configuration(c.env).origin;
}
function wrongOrigin(c: Context<AppEnv>) {
  return errorResponse(
    "wrong_origin",
    "Open " + configuration(c.env).origin + " to sign in. If the address changed, update PUBLIC_ORIGIN on the server.",
    403,
  );
}
function canAttempt(c: Context<AppEnv>, email: string) {
  return (
    allowed(c.env, "ip:" + (c.env.SOURCE_IP ?? "local"), 80) && allowed(c.env, "account:" + email, 12)
  );
}
function clearSession(c: Context<AppEnv>) {
  deleteCookie(c, cookie, { path: "/api", secure: configuration(c.env).origin.startsWith("https:") });
}

export const accounts = new Hono<AppEnv>();

accounts.post("/auth/redeem", async (c) => {
  if (!fromReader(c)) return wrongOrigin(c);
  const input = await parseJsonBody(c, redeemSchema);
  if (input instanceof Response) return input;
  if (!canAttempt(c, input.email)) return limited();
  if (!(await redeem(c.env, input)))
    return errorResponse(
      "invalid_code",
      "This code is invalid or expired. Check the email and code.",
      400,
    );
  return c.body(null, 204);
});

for (const kind of ["web", "device"] as const) {
  accounts.post(kind === "web" ? "/auth/session" : "/auth/login", async (c) => {
    if (kind === "web" && !fromReader(c)) return wrongOrigin(c);
    const input = await parseJsonBody(c, loginRequestSchema);
    if (input instanceof Response) return input;
    if (!canAttempt(c, input.email)) return limited();
    const store = c.get("store");
    const user = store.accounts.getUserByEmail(input.email);
    if (!(await verifyPassword(input.password, user?.passwordHash)) || !user)
      return errorResponse("unauthorized", "Invalid email or password", 401);
    const { record, token } = newToken(user, input.client_name, kind, c.env.TOKEN_PEPPER);
    if (!store.accounts.insertAccessToken(record, user.passwordHash)) return invalid();
    if (kind === "web") {
      setCookie(c, cookie, token, {
        path: "/api",
        httpOnly: true,
        secure: configuration(c.env).origin.startsWith("https:"),
        sameSite: "Strict",
        maxAge: 30 * 86400,
      });
    }
    return c.json({
      user: describeUser(user),
      token_info: describeToken(record, record.id),
      ...(kind === "device" ? { token } : {}),
    });
  });
}

accounts.use("*", async (c, next) => {
  const path = c.req.path.replace(/^\/api(?=\/)/, "");
  if (path.startsWith("/public/shares/")) return next();
  const bearer = parseBearerToken(c.req.header("authorization"));
  const credential = bearer ?? getCookie(c, cookie);
  if (!credential) return invalid();
  const store = c.get("store");
  const auth = store.accounts.getAuthByTokenHash(hashToken(credential, c.env.TOKEN_PEPPER));
  if (!auth || auth.token.revokedAt || auth.token.expiresAt <= nowIso()) return invalid();
  const { user, token } = auth;
  const viaCookie = !bearer;
  if ((token.kind === "web") !== viaCookie) return invalid();
  if (token.kind === "web") {
    if (write(c) && !fromReader(c)) return forbidden();
    const expected = c.req.header("X-URL-Keep-User");
    if (expected && expected !== user.id) return invalid();
  } else if (/^\/(tokens|admin|account)(\/|$)|^\/auth\/password/.test(path)) return forbidden();
  if (
    token.kind === "read" &&
    (write(c) ||
      !/^\/(sync\/(manifest|revision)|articles\/[^/]+\/body|bookmarks\/by-url|bookmarks\/[^/]+\/x|auth\/me)$/.test(path))
  )
    return forbidden();
  if (token.kind === "save" && !(c.req.method === "POST" && path === "/bookmarks")) return forbidden();
  if (path === "/account/import" && write(c)) {
    if (!allowed(c.env, "import:" + user.id, 25000, 86400)) return limited();
  } else if (write(c) && path !== "/auth/logout") {
    if (!allowed(c.env, "write:" + user.id, 600, 3600)) return limited();
    if (/\/(capture|extract)$/.test(path) && !allowed(c.env, "extract:" + user.id, 240, 3600))
      return limited();
    if (path.endsWith("/x/refresh") &&
        !allowed(c.env, "x:" + user.id, 120, 3600)) return limited();
    if (path.includes("/narration") && !allowed(c.env, "audio:" + user.id, 30, 86400)) return limited();
  }
  if (shouldRefreshLastUsed(token.lastUsedAt, nowIso()))
    store.accounts.updateAccessTokenLastUsed(token.id, nowIso());
  c.set("auth", auth);
  await next();
});

accounts.get("/auth/me", (c) => {
  const { user, token } = c.get("auth");
  return c.json({ user: describeUser(user), token_info: describeToken(token, token.id) });
});
accounts.post("/auth/logout", (c) => {
  const { token } = c.get("auth");
  c.get("store").accounts.revokeAccessToken(token.id, nowIso());
  if (token.kind === "web") clearSession(c);
  return c.body(null, 204);
});
accounts.post("/admin/codes", async (c) => {
  if (!c.get("auth").user.owner) return forbidden();
  const input = await parseJsonBody(c, issueCodeSchema);
  if (input instanceof Response) return input;
  const result = issueCode(c.env.DB, c.env.TOKEN_PEPPER, input.email, input.kind);
  if (!result)
    return errorResponse(
      "wrong_account",
      input.kind === "invite" ? "Already a member" : "No such member",
      409,
    );
  return c.json(result, 201);
});
accounts.patch("/auth/password", async (c) => {
  const { user } = c.get("auth");
  const input = await parseJsonBody(c, changePasswordRequestSchema);
  if (input instanceof Response) return input;
  if (!canAttempt(c, user.email)) return limited();
  if (!(await verifyPassword(input.current_password, user.passwordHash)))
    return errorResponse("incorrect_password", "Current password is incorrect", 400);
  const changed = c.env.DB.run(
    "UPDATE users SET password_hash=? WHERE id=? AND password_hash=?",
    await hashPassword(input.new_password),
    user.id,
    user.passwordHash,
  );
  if (!changed.changes) return invalid();
  clearSession(c);
  return c.body(null, 204);
});
accounts.delete("/account", async (c) => {
  const { user } = c.get("auth");
  if (user.owner) return errorResponse("owner", "Transfer ownership before deleting the owner", 409);
  const input = await parseJsonBody(c, confirmPasswordSchema);
  if (input instanceof Response) return input;
  if (!canAttempt(c, user.email)) return limited();
  if (!(await verifyPassword(input.password, user.passwordHash)))
    return errorResponse("incorrect_password", "Incorrect password", 400);
  const deleted = c.env.DB.run(
    "DELETE FROM users WHERE id=? AND password_hash=? AND owner=0",
    user.id,
    user.passwordHash,
  );
  if (!deleted.changes) return invalid();
  clearSession(c);
  return c.body(null, 204);
});
accounts.get("/tokens", (c) => {
  const { user, token } = c.get("auth");
  return c.json({
    items: c
      .get("store")
      .accounts.listAccessTokens(user.id)
      .map((item) => describeToken(item, token.id))
      .sort((a, b) => Number(b.current) - Number(a.current)),
  });
});
accounts.post("/tokens", async (c) => {
  const input = await parseJsonBody(c, createTokenRequestSchema);
  if (input instanceof Response) return input;
  const { user, token: current } = c.get("auth");
  const { record, token } = newToken(user, input.name, input.kind, c.env.TOKEN_PEPPER);
  if (!c.get("store").accounts.insertAccessToken(record, user.passwordHash)) return invalid();
  return c.json({ item: describeToken(record, current.id), token }, 201);
});
accounts.delete("/tokens/:id", (c) => {
  const { user, token } = c.get("auth");
  const id = c.req.param("id");
  if (id === token.id) return errorResponse("invalid_request", "Use logout for the current token", 400);
  const existing = c.get("store").accounts.getAccessTokenById(user.id, id);
  if (!existing || existing.revokedAt) return errorResponse("not_found", "Token not found", 404);
  c.get("store").accounts.revokeAccessToken(id, nowIso());
  return c.body(null, 204);
});
