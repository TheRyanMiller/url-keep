import { createServer, type Server, type RequestListener } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { getMimeType } from "hono/utils/mime";
import { readerAssets } from "./assets";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { api } from "../app";
import { startJobs } from "../jobs";
import { issueSetup } from "../accounts";
import { runtime, port, host, directory, setupLink } from "./runtime";
import { fetchPage } from "./fetch";
import { describeInstance } from "../instance";
import { findSharePreview, withSharePreview } from "../share-preview";

function webReader(env: ReturnType<typeof runtime>) {
  const reader = new Hono();
  const asset = readerAssets();
  reader.use("*", async (c, next) => {
    const player = c.req.path === "/player.html";
    c.header("Referrer-Policy", player ? "strict-origin-when-cross-origin" : "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header(
      "Content-Security-Policy",
      player
        ? "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src https://www.youtube-nocookie.com; frame-ancestors 'self'; base-uri 'none'"
        : "default-src 'self'; script-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; media-src 'self' blob: https:; frame-src 'self' https://player.vimeo.com https://www.loom.com; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    );
    await next();
  });
  reader.use("/assets/*", compress());
  reader.get("*", (c) => {
    const name = c.req.path.slice(1) || "index.html";
    const content = asset(name);
    if (!content && (name.startsWith("assets/") || name.startsWith("icons/"))) return c.notFound();
    if (!content || name === "index.html" || name === "sw.js") c.header("Cache-Control", "no-cache");
    // Only Vite's content-addressed assets have a permanent URL for these exact bytes.
    if (content && name.startsWith("assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
    c.header("Content-Type", getMimeType(content ? name : "index.html") || "application/octet-stream");
    const preview = content ? null : findSharePreview(env, c.req.path);
    if (preview) return c.body(withSharePreview(new TextDecoder().decode(asset("index.html")!), preview));
    return c.body(content ?? asset("index.html")!);
  });
  return reader;
}

type Options = {
  setupCommand: string;
  development?: (server: Server) => Promise<{ middlewares: RequestListener; close(): Promise<void> }>;
};

export async function start(interactive: boolean, options: Options) {
  const server = createServer();
  const dev = await options.development?.(server);
  const env = runtime();
  const info = describeInstance(env);
  const reader = dev?.middlewares ?? getRequestListener(webReader(env).fetch, { hostname: host });
  const backend = api();
  const handleApi = getRequestListener((request, bindings) => {
    const source = process.env.TRUST_PROXY === "true" ? request.headers.get("X-Real-IP") : null;
    return backend.fetch(request, {
      ...env,
      SOURCE_IP: source || bindings.incoming.socket.remoteAddress,
      FETCH_PAGE: fetchPage,
    });
  }, { hostname: host });
  server.on("request", (req, res) => {
    if (/^\/api(?:[/?]|$)/.test(req.url ?? "")) void handleApi(req, res);
    else void reader(req, res);
  });
  server.once("error", (error: NodeJS.ErrnoException) => {
    console.error(error.code === "EADDRINUSE"
      ? `Port ${port} is already in use on ${host}. Stop the other server or set PORT to a free port.`
      : `Unable to listen on ${host}:${port}. ${error.message}`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    if (interactive && info.setup_required) {
      console.log("URL Keep is ready. Open this private link to create your owner account.\n");
      console.log(setupLink(env.PUBLIC_ORIGIN, issueSetup(env.DB, env.TOKEN_PEPPER)));
      console.log("\nIf you need a new code, run", options.setupCommand);
    } else {
      console.log("URL Keep ready at", env.PUBLIC_ORIGIN);
      if (info.setup_required) console.log("Get a one-time owner code with", options.setupCommand);
    }
    console.log("Data directory", directory);
    if (interactive) console.log("Press Ctrl+C to stop.");
  });

  const stopJobs = startJobs({ ...env, FETCH_PAGE: fetchPage });
  async function shutdown() {
    // Unfinished leases and cleanup requests are durable on the next start.
    setTimeout(() => process.exit(1), 20000).unref();
    await Promise.all([
      stopJobs(),
      dev?.close(),
      new Promise<void>((resolve) => server.close(() => resolve())),
    ]);
    env.DB.close();
    process.exit(0);
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
