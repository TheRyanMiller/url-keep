import { serve } from "@hono/node-server";
import { getMimeType } from "hono/utils/mime";
import { readerAssets } from "./assets";
import { Hono } from "hono";
import { api } from "../app";
import { startJobs } from "../jobs";
import { issueSetup } from "../accounts";
import { join } from "node:path";
import { VideoDownloads, videoConfig } from "../video-downloads";
import { runtime, port, host, directory } from "./runtime";
import { fetchPage } from "./fetch";
import { describeInstance } from "../instance";
import { findSharePreview, withSharePreview } from "../share-preview";

export function start(interactive: boolean) {
  const downloads = new VideoDownloads(join(directory, "video-tmp"), videoConfig(process.env));
  const env = { ...runtime(), DOWNLOADS: downloads };
  downloads.syncPolicy(env.DB);
  const info = describeInstance(env);
  const reader = new Hono();
  const asset = readerAssets();
  reader.use("*", async (c, next) => {
    const player = c.req.path === "/player.html";
    c.header("Referrer-Policy", player ? "strict-origin-when-cross-origin" : "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header(
      "Content-Security-Policy",
      player
        ? "sandbox allow-scripts allow-popups; default-src 'none'; script-src 'self' https://www.youtube.com https://s.ytimg.com; style-src 'unsafe-inline'; frame-src https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'self'; base-uri 'none'"
        : "default-src 'self'; script-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; media-src 'self' blob: https:; frame-src 'self' https://player.vimeo.com https://www.loom.com; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    );
    await next();
  });
  reader.get("*", (c) => {
    if (!asset) return c.notFound();
    const name = c.req.path.slice(1) || "index.html";
    const content = asset(name);
    if (!content && (name.startsWith("assets/") || name.startsWith("icons/"))) return c.notFound();
    if (!content || name === "index.html" || name === "sw.js") c.header("Cache-Control", "no-cache");
    c.header("Content-Type", getMimeType(content ? name : "index.html") || "application/octet-stream");
    const preview = content ? null : findSharePreview(env, c.req.path);
    if (preview) return c.body(withSharePreview(new TextDecoder().decode(asset("index.html")!), preview));
    return c.body(content ?? asset("index.html")!);
  });
  const backend = api();
  const server = serve(
    {
      port,
      hostname: host,
      fetch(request, bindings) {
        const path = new URL(request.url).pathname;
        if (path === "/api" || path.startsWith("/api/")) {
          const source = process.env.TRUST_PROXY === "true" ? request.headers.get("X-Real-IP") : null;
          return backend.fetch(request, {
            ...env,
            SOURCE_IP: source || bindings.incoming.socket.remoteAddress,
            FETCH_PAGE: fetchPage,
          });
        }
        return reader.fetch(request);
      },
    },
    () => {
      console.log("URL Keep ready at", env.PUBLIC_ORIGIN);
      if (info.setup_required) {
        if (interactive) console.log("One-time setup code:", issueSetup(env.DB, env.TOKEN_PEPPER));
        else console.log("Run url-keep setup to get a one-time code.");
      }
    },
  );
  server.once("error", (error) => {
    console.error("Unable to listen on " + host + ":" + port + ". " + error.message);
    process.exit(1);
  });

  const stopJobs = startJobs({ ...env, FETCH_PAGE: fetchPage });
  async function shutdown() {
    // Unfinished leases and cleanup requests are durable on the next start.
    setTimeout(() => process.exit(1), 20000).unref();
    await Promise.all([stopJobs(), downloads.close(), new Promise<void>((resolve) => server.close(() => resolve()))]);
    env.DB.close();
    process.exit(0);
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
