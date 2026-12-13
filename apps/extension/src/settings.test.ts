import { afterEach, expect, it, vi } from "vitest";
import { connection, permission, createClient } from "./settings";
import { serverOrigin } from "@url-keep/shared";

afterEach(() => vi.unstubAllGlobals());

it("limits permissions to the chosen host and connects to the selected port", async () => {
  expect(permission("https://reading.example:8443")).toEqual({
    origins: ["https://reading.example/*"],
  });
  for (const address of [
    "http://reading.example",
    "https://user@reading.example",
    "https://reading.example/app",
    "https://reading.example?q=1",
  ])
    expect(() => serverOrigin(address)).toThrow();
  const request = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  await createClient("https://reading.example:8443").health();
  expect(request).toHaveBeenCalledWith(
    "https://reading.example:8443/api/health",
    expect.objectContaining({ redirect: "error", credentials: "omit" }),
  );
});

it("rejects a capture after sign-out or a change of account", async () => {
  const get = vi
    .fn()
    .mockResolvedValueOnce({ session: { id: "a" } })
    .mockResolvedValueOnce({ session: { id: "b" } })
    .mockResolvedValueOnce({});
  vi.stubGlobal("chrome", { storage: { local: { get } } });
  expect((await connection("a")).id).toBe("a");
  await expect(connection("a")).rejects.toThrow("Account changed");
  await expect(connection("a")).rejects.toThrow("Account changed");
});
