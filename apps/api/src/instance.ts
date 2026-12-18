import { CAPTURE_REQUEST_MAX_BYTES, serverOrigin, type Instance } from "@url-keep/shared";
import type { ServerContext } from "./types";

export function narrationEnabled(env: Omit<ServerContext, "DB">) {
  return !!(env.NARRATION_SERVICE_TOKEN?.trim() && env.NARRATION_SERVICE_ORIGIN);
}
export function configuration(env: Omit<ServerContext, "DB">) {
  if (!env.TOKEN_PEPPER || env.TOKEN_PEPPER.length < 32)
    throw new Error("Invalid credential secret in the data directory");
  let origin: string;
  try {
    origin = serverOrigin(env.PUBLIC_ORIGIN);
  } catch {
    throw new Error("Invalid PUBLIC_ORIGIN. Use an HTTPS address without a path, such as https://keep.example.com, or HTTP on localhost.");
  }
  const narration = narrationEnabled(env);
  if (!!env.NARRATION_SERVICE_TOKEN?.trim() !== !!env.NARRATION_SERVICE_ORIGIN)
    throw new Error("Provide both narration origin and token or neither");
  if (narration) {
    const provider = new URL(env.NARRATION_SERVICE_ORIGIN!);
    if (provider.username || provider.password || provider.search || provider.hash)
      throw new Error("Invalid narration address");
    serverOrigin(provider.origin);
  }
  if (env.X_THREADS && !["true", "false"].includes(env.X_THREADS))
    throw new Error("Invalid X_THREADS");
  if (env.PUBLIC_SHARING && !["true", "false"].includes(env.PUBLIC_SHARING))
    throw new Error("Invalid PUBLIC_SHARING");
  return {
    origin,
    capabilities: {
      narration,
      public_sharing: env.PUBLIC_SHARING === "true",
      x_threads: env.X_THREADS === "true",
    },
  };
}

export function describeInstance(env: ServerContext): Instance {
  const { capabilities } = configuration(env);
  const row = env.DB.get<{
    id: string;
    epoch: string;
    fresh: number;
  }>(`SELECT id,epoch,NOT EXISTS(SELECT 1 FROM users) AS fresh
    FROM instance WHERE singleton=1`);
  if (!row) throw new Error("Missing URL Keep instance");
  return {
    id: row.id,
    epoch: row.epoch,
    setup_required: !!row.fresh,
    protocol: 1,
    capabilities,
    limits: { capture_bytes: CAPTURE_REQUEST_MAX_BYTES },
  };
}
