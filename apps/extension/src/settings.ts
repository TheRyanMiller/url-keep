import { UrlKeepClient } from "@url-keep/api-client";
import { serverOrigin } from "@url-keep/shared";

export const SESSION_KEY = "session";
export const QUICK_SAVE_KEY = "url_keep_quick_save";

export type Connection = {
  id: string;
  origin: string;
  token: string;
  email: string;
  captureBytes: number;
};

export function permission(origin: string) {
  const url = new URL(serverOrigin(origin));
  return { origins: [`${url.protocol}//${url.hostname}/*`] };
}

export async function connection(expected?: string): Promise<Connection> {
  const stored = await chrome.storage.local.get(SESSION_KEY);
  const session = stored[SESSION_KEY] as Connection | undefined;
  if (!session || (expected && session.id !== expected))
    throw new Error("Account changed. Open URL Keep again.");
  return session;
}

export function createClient(origin: string, token?: string) {
  return new UrlKeepClient({ baseUrl: serverOrigin(origin) + "/api", getToken: () => token ?? null });
}
