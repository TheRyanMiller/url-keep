// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { freshImport } from "./fresh-import";

const gone = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));
const settled = (promise: Promise<unknown>) =>
  Promise.race([promise.then(() => "loaded"), new Promise((resolve) => setTimeout(resolve, 20, "pending"))]);

beforeEach(() => sessionStorage.clear());

it("returns a part that loads", async () => {
  const reload = vi.fn();
  expect(await freshImport(() => Promise.resolve("part"), reload)).toBe("part");
  expect(reload).not.toHaveBeenCalled();
});

it("loads the page again when a part of an older build is gone", async () => {
  const reload = vi.fn();
  expect(await settled(freshImport(gone, reload))).toBe("pending");
  expect(reload).toHaveBeenCalledOnce();
});

it("fails instead of reloading in a loop", async () => {
  const reload = vi.fn();
  void freshImport(gone, reload);
  await expect(freshImport(gone, reload)).rejects.toThrow("dynamically imported");
  expect(reload).toHaveBeenCalledOnce();
});
