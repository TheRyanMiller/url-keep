import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { emailSchema } from "@url-keep/shared";
import pkg from "../../../../package.json" with { type: "json" };
import { databaseFile, directory, port, runtime, settings } from "./runtime";
import { openLibrary, snapshot } from "./backup";
import { verifyDatabase } from "../database";
import { issueCode, issueSetup } from "../accounts";

const version = "URL Keep " + pkg.version;
const help = `${version}

  url-keep                   Start the server and show first-run setup in a terminal
  url-keep serve             Run unattended
  url-keep setup             Print a new one-time owner code
  url-keep invite EMAIL      Invite a reader
  url-keep recover EMAIL     Reset access to an existing account
  url-keep transfer-owner EMAIL
  url-keep backup FILE       Save a consistent copy of all libraries
  url-keep restore FILE      Restore into an empty data directory
  url-keep doctor            Check configuration and database integrity
  url-keep version

Data directory  ${directory}
Set DATA_DIR to use another directory. Set PUBLIC_ORIGIN to your HTTPS address.`;

async function main() {
  const [command, arg, ...extra] = process.argv.slice(2);
  const needsArg = ["invite", "recover", "transfer-owner", "backup", "restore"].includes(command);
  if (
    extra.length ||
    (needsArg ? !arg : arg !== undefined && !(command === "doctor" && arg === "--live"))
  )
    throw new Error(help);
  switch (command) {
    case "help":
    case "--help":
    case "-h":
      return console.log(help);
    case "version":
    case "--version":
      return console.log(version);
    case undefined:
    case "serve": {
      const { start } = await import("./server");
      return start(!command && !!process.stdout.isTTY);
    }
    case "doctor": {
      if (arg === "--live") {
        const response = await fetch("http://127.0.0.1:" + port + "/api/ready", {
          signal: AbortSignal.timeout(3000),
        });
        if (!response.ok) throw new Error("Server is not ready");
        return console.log("Ready");
      }
      console.log(version);
      console.log("Data directory", directory);
      const db = openLibrary(databaseFile);
      try {
        const env = settings();
        const { videoConfig, toolVersions } = await import("../video-downloads");
        const videos = videoConfig(process.env);
        if (videos.hosts.size || videos.videos.size)
          console.log("Video downloads enabled for", videos.hosts.size, "hosts and", videos.videos.size, "videos");
        if (videos.tools) {
          const { ytdlp, ffmpeg } = toolVersions(videos.tools);
          console.log("yt-dlp", ytdlp);
          console.log(ffmpeg);
        }
        verifyDatabase(db);
        console.log("Origin", env.PUBLIC_ORIGIN);
        console.log("Configuration, migrations and SQLite integrity OK");
      } finally {
        db.close();
      }
      return;
    }
    case "backup":
    case "restore": {
      await snapshot(resolve(arg), command === "restore");
      if (command === "restore") {
        console.log("Restore verified. Sign in again on each device.");
      } else console.log("Backup verified.");
      return;
    }
    case "setup":
    case "invite":
    case "recover":
    case "transfer-owner":
      break;
    default:
      throw new Error(help);
  }

  if (command !== "setup" && !existsSync(databaseFile)) throw new Error("Start URL Keep first.");
  const { DB: db, TOKEN_PEPPER: pepper } = runtime();
  try {
    if (command === "setup") return console.log(issueSetup(db, pepper));
    const email = emailSchema.safeParse(arg);
    if (!email.success) throw new Error("Provide a valid email address.");
    if (command === "transfer-owner") {
      const [result] = db.batch([
        [
          "UPDATE users SET owner=0 WHERE owner=1 AND EXISTS(SELECT 1 FROM users WHERE email=? AND owner=0)",
          email.data,
        ],
        ["UPDATE users SET owner=1 WHERE email=? AND changes()=1", email.data],
      ]);
      if (!result.changes) throw new Error("Select another existing member.");
      return console.log("Ownership transferred. Refresh both browsers.");
    }
    const result = issueCode(db, pepper, email.data, command);
    if (!result) throw new Error("Check the account and command.");
    console.log(result.code);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
