import "./source.mjs";

// A fresh clone and a checkout after "git pull" should both run the current reader.
// Operator commands, including setup and backup, don't need a frontend build.
if (process.argv.length === 2 || process.argv[2] === "serve") {
  const { build } = await import("vite");
  console.log("Building the web reader…");
  await build({ root: "apps/web", logLevel: "error" });
}
await import("../apps/api/src/node/cli.ts");
