import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { Database } from "../database";
import { makeOpaqueToken } from "../utils";
import { configuration } from "../instance";

process.umask(0o077);
export const directory = resolve(process.env.DATA_DIR || resolve(homedir(), ".url-keep"));
export const databaseFile = resolve(directory, "keep.sqlite");
export const port = Number(process.env.PORT || 8788);
export const host = process.env.HOST || "127.0.0.1";

export function setupLink(origin: string, code: string) {
  // Fragments stay in the browser, out of requests and reverse proxy access logs.
  return origin + "/login#setup=" + code;
}

export function settings(create = false) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT. Choose a number between 1 and 65535.");
  if (process.env.TRUST_PROXY && !["true", "false"].includes(process.env.TRUST_PROXY))
    throw new Error("Invalid TRUST_PROXY");
  const path = resolve(directory, "pepper");
  const fresh = !existsSync(path);
  const env = {
    PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN || "http://localhost:" + port,
    TOKEN_PEPPER: fresh ? makeOpaqueToken() : readFileSync(path, "utf8").trim(),
    X_THREADS: process.env.X_THREADS ?? "true",
    PUBLIC_SHARING: process.env.PUBLIC_SHARING,
    NARRATION_SERVICE_TOKEN: process.env.NARRATION_SERVICE_TOKEN,
    NARRATION_SERVICE_ORIGIN: process.env.NARRATION_SERVICE_ORIGIN,
  };
  env.PUBLIC_ORIGIN = configuration(env).origin;
  if (fresh) {
    if (!create || existsSync(databaseFile)) throw new Error("Missing credential secret in " + directory);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, env.TOKEN_PEPPER, { flag: "wx" });
  }
  return env;
}

export function runtime() {
  return { ...settings(true), DB: new Database(databaseFile) };
}
