import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isSea } from "node:sea";
import { emailSchema } from "@url-keep/shared";
import pkg from "../../../../package.json" with { type: "json" };
import { databaseFile, directory, host, port, runtime, settings, setupLink } from "./runtime";
import { openLibrary, snapshot } from "./backup";
import { verifyDatabase } from "../database";
import { issueCode, issueSetup } from "../accounts";

const source = import.meta.url.endsWith("/cli.ts");
const local = isSea() && dirname(process.execPath) === process.cwd();
const program = local ? (process.platform === "win32" ? ".\\url-keep.exe" : "./url-keep") : "url-keep";
const commandName = source ? "npm start --" : program;
const version = "URL Keep " + pkg.version;
function usage(args: string, description: string) {
  const command = args ? commandName + " " + args : source ? "npm start" : program;
  return "  " + command.padEnd(36) + description;
}
const help = [
  version,
  "",
  usage("", "Start the server and show first-run setup in a terminal"),
  usage("serve", "Run unattended without printing a setup link"),
  usage("setup [--link]", "Replace the one-time owner code or print a new link"),
  usage("invite EMAIL", "Invite a reader"),
  usage("recover EMAIL", "Reset access to an existing account"),
  usage("transfer-owner EMAIL", "Make an existing reader the owner"),
  usage("backup FILE", "Save a consistent copy of all libraries"),
  usage("restore FILE", "Restore into an empty directory (- reads stdin)"),
  usage("doctor", "Check configuration and database integrity"),
  usage("doctor --live", "Check the running server"),
  usage("version", "Print the installed version"),
  "",
  "Data directory  " + directory,
  "DATA_DIR changes the storage directory. PORT changes the local port (default 8788).",
  "Set PUBLIC_ORIGIN to your HTTPS address when using a reverse proxy.",
].join("\n");

async function main() {
  const [command, arg, ...extra] = process.argv.slice(2);
  const needsArg = ["invite", "recover", "transfer-owner", "backup", "restore"].includes(command);
  const flag = (command === "doctor" && arg === "--live") || (command === "setup" && arg === "--link");
  if (extra.length || (needsArg ? !arg : arg !== undefined && !flag))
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
      return start(!command && !!process.stdout.isTTY, { setupCommand: commandName + " setup" });
    }
    case "doctor": {
      if (arg === "--live") {
        const address = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
        const target = `http://${address.includes(":") ? "[" + address + "]" : address}:${port}/api/ready`;
        const response = await fetch(target, { signal: AbortSignal.timeout(3000) }).catch(() => null);
        const ready = response?.ok && (await response.json().catch(() => null))?.ok === true;
        if (!ready)
          throw new Error(
            `URL Keep is not ready at ${target}. Check that the server is running with the same HOST and PORT.`,
          );
        return console.log("Ready");
      }
      console.log(version);
      console.log("Data directory", directory);
      const db = openLibrary(databaseFile);
      try {
        const env = settings();
        verifyDatabase(db);
        console.log("Origin", env.PUBLIC_ORIGIN);
        console.log("Configuration and SQLite integrity OK");
      } finally {
        db.close();
      }
      return;
    }
    case "backup":
    case "restore": {
      const restore = command === "restore";
      await snapshot(restore && arg === "-" ? "-" : resolve(arg), restore);
      if (restore) {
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
  const { DB: db, TOKEN_PEPPER: pepper, PUBLIC_ORIGIN: origin } = runtime();
  try {
    if (command === "setup") {
      const code = issueSetup(db, pepper);
      return console.log(arg === "--link" ? setupLink(origin, code) : code);
    }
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
