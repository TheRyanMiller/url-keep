import "./source.mjs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
process.env.DATA_DIR ||= resolve(root, "apps/api/data");
process.env.HOST = "127.0.0.1";
process.env.PORT ||= "5173";
process.env.PUBLIC_ORIGIN = "http://localhost:" + process.env.PORT;

if (process.argv[2] === "setup") {
  await import("../apps/api/src/node/cli.ts");
} else {
  const { start } = await import("../apps/api/src/node/server.ts");
  await start(!!process.stdout.isTTY, {
    setupCommand: "npm run dev:setup",
    development: async (server) => {
      const { createServer } = await import("vite");
      return createServer({
        root: resolve(root, "apps/web"),
        configLoader: "native",
        server: {
          middlewareMode: true,
          hmr: { server },
        },
      });
    },
  });
}
