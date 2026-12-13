import { Hono } from "hono";
import { Store } from "./store";
import { errorResponse, type AppEnv } from "./http";
import { configuration, describeInstance } from "./instance";
import { accounts } from "./routes/accounts";
import { narration } from "./routes/narration";
import { shares } from "./routes/shares";
import { transfer } from "./routes/transfer";
import { downloads } from "./routes/downloads";
import { watch } from "./routes/watch";
import { library } from "./routes/library";

export function createApp() {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (String(error).includes("library_limit"))
      return errorResponse("library_limit", "Library storage limit reached", 409);
    console.error("Request failed", c.req.method, error.name);
    return errorResponse("server_error", "Request failed", 500);
  });
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "default-src 'none'; sandbox");
    c.header("X-Content-Type-Options", "nosniff");
    await next();
  });
  app.get("/health", (c) => c.json({ ok: true }));
  app.get("/ready", (c) => {
    try {
      describeInstance(c.env);
      return c.json({ ok: true });
    } catch {
      return errorResponse("not_ready", "Check configuration and database migrations", 503);
    }
  });
  app.use("*", async (c, next) => {
    const { capabilities } = configuration(c.env);
    c.set("store", new Store(c.env.DB));
    const path = c.req.path;
    if (
      c.req.method !== "OPTIONS" &&
      ((!capabilities.narration && path.includes("/narration")) ||
        (!capabilities.public_sharing && (path.includes("/public/shares/") || path.endsWith("/share"))))
    )
      return errorResponse("disabled", "Feature disabled on this server", 404);
    await next();
  });
  app.get("/instance", (c) => {
    c.header("Content-Location", configuration(c.env).origin + "/api/instance");
    return c.json(describeInstance(c.env));
  });
  app.route("/", accounts);
  app.route("/", transfer);
  app.route("/", shares);
  app.route("/", narration);
  app.route("/", downloads);
  app.route("/", watch);
  app.route("/", library);
  return app;
}
export function api() {
  return new Hono<AppEnv>().route("/api", createApp());
}
