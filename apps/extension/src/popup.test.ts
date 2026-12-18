// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const html = readFileSync(resolve(import.meta.dirname, "popup.html"), "utf8");
const origin = "https://keep.example";
const session = { id: "s", origin, token: "t", email: "reader@keep.example", captureBytes: 1e6 };
const story = { id: 7, url: "https://www.news.example/story", title: "A story" };
const now = "2026-12-17T15:00:00.000Z";
const bookmark = {
  id: "saved",
  url: story.url,
  normalized_url: story.url,
  bucket: "reading",
  title: story.title,
  title_source: "client",
  image_url: null,
  site_name: null,
  saved_via: "extension",
  created_at: now,
  updated_at: now,
  extraction_status: "pending",
  share_url: null,
};
const savedAnswer = () => Response.json({ item: { bookmark, article: null }, outcome: "queued" });
const refused = (status: number) =>
  Response.json({ error: { code: "refused", message: "Not here." } }, { status });

type Server = (request: string) => Response | Promise<Response>;
type Setup = { quick?: boolean; tab?: Partial<typeof story>; server?: Server; capture?: unknown };

// Opens the panel on a tab, against a server that answers "METHOD /path".
async function open({ quick = true, tab = story, server = savedAnswer, capture }: Setup = {}) {
  document.documentElement.innerHTML = html.slice(html.indexOf("<head>"), html.indexOf("</html>"));
  const stored: Record<string, unknown> = { session, url_keep_quick_save: quick };
  const requests: string[] = [];
  const sendMessage = vi.fn(async () => capture ?? { outcome: "captured" });
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => stored,
        set: async (values: object) => void Object.assign(stored, values),
        remove: async (key: string) => void delete stored[key],
      },
    },
    permissions: { contains: async () => true, request: async () => true, remove: async () => true },
    tabs: { query: async () => [tab] },
    scripting: { executeScript: async () => [{ result: tab }] },
    runtime: { sendMessage },
  });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${new URL(input).pathname.replace("/api", "")}`;
    requests.push(request);
    return server(request);
  });
  vi.resetModules();
  await import("./popup");
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const page = get("page");
  return {
    get,
    requests,
    sendMessage,
    state: () => page.dataset.state,
    reaches: (state: string) => vi.waitFor(() => expect(page.dataset.state).toBe(state)),
    button: (id: string) => get<HTMLButtonElement>(id),
  };
}

let close: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  close = vi.fn();
  vi.stubGlobal("close", close);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("ends a one-click save on the confirmation, names it, then closes", async () => {
  const panel = await open();
  await panel.reaches("saved");
  expect(panel.get("page").hasAttribute("data-animate")).toBe(true);
  expect(panel.get("title").textContent).toBe("A story");
  expect(panel.get("host").textContent).toBe("news.example");
  expect(panel.get("status").textContent).toBe("page saved");
  expect(panel.get("save-name").textContent).toBe("saved");
  expect(panel.button("save").disabled).toBe(true);
  expect(panel.button("update").hidden || panel.button("remove").hidden).toBe(false);
  expect(document.body.classList.contains("booting")).toBe(false);
  expect(close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1400);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each(["before", "after"])("stays open while the pointer is on it (arriving %s the save ends)", async (arrives) => {
  const panel = await open();
  if (arrives === "before") document.body.dispatchEvent(new Event("pointerenter"));
  await panel.reaches("saved");
  if (arrives === "after") document.body.dispatchEvent(new Event("pointerenter"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(close).not.toHaveBeenCalled();
  document.body.dispatchEvent(new Event("pointerleave"));
  await vi.advanceTimersByTimeAsync(700);
  expect(close).toHaveBeenCalledTimes(1);
});

it("shows a page already in the list as saved, without the show or the exit", async () => {
  const panel = await open({ quick: false, server: () => Response.json({ item: bookmark }) });
  await panel.reaches("saved");
  expect(panel.get("page").hasAttribute("data-animate")).toBe(false);
  expect(panel.requests).toEqual(["GET /bookmarks/by-url"]);
  expect(panel.button("update").hidden || panel.button("remove").hidden).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(close).not.toHaveBeenCalled();
});

it("leaves keyboard users time to reach the saved page actions", async () => {
  const panel = await open();
  await panel.reaches("saved");
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  await vi.advanceTimersByTimeAsync(5000);
  expect(close).not.toHaveBeenCalled();
  panel.button("remove").click();
  expect(panel.state()).toBe("confirm");
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(panel.state()).toBe("saved");
  expect(panel.requests.some(request => request.startsWith("DELETE"))).toBe(false);
});

it("offers to save a page that is not in the list", async () => {
  const panel = await open({
    quick: false,
    server: (request) => (request.startsWith("GET") ? refused(404) : savedAnswer()),
  });
  await panel.reaches("ready");
  expect(panel.get("save-name").textContent).toBe("save");
  expect(panel.button("update").hidden && panel.button("remove").hidden).toBe(true);
  panel.button("save").click();
  await panel.reaches("saved");
  expect(panel.requests).toEqual(["GET /bookmarks/by-url", "POST /bookmarks"]);
});

it("removes in two presses, the second on the bar", async () => {
  const panel = await open({
    quick: false,
    server: (request) =>
      request.startsWith("DELETE")
        ? new Response(null, { status: 204 })
        : Response.json({ item: bookmark }),
  });
  await panel.reaches("saved");
  panel.button("remove").click();
  expect(panel.state()).toBe("confirm");
  expect(panel.get("save-name").textContent).toBe("remove");
  expect(panel.button("remove").getAttribute("aria-label")).toBe("keep this page");
  expect(panel.button("update").hidden).toBe(true);

  panel.button("remove").click();
  expect(panel.state()).toBe("saved");
  expect(panel.requests).not.toContain("DELETE /bookmarks/saved");

  panel.button("remove").click();
  panel.button("save").click();
  await panel.reaches("ready");
  expect(panel.requests).toContain("DELETE /bookmarks/saved");
  expect(panel.get("status").textContent).toBe("removed");
  expect(panel.button("remove").hidden).toBe(true);
});

it("says so when the server can't be reached, and offers another try", async () => {
  const panel = await open({ server: () => Promise.reject(new TypeError("Failed to fetch")) });
  await panel.reaches("failed");
  expect(panel.get("save-name").textContent).toBe("retry");
  expect(panel.button("save").disabled).toBe(false);
  expect(panel.get("host").hidden).toBe(true);
  expect(panel.get("note").textContent).toBe("can’t reach your server");
  expect(panel.get("note").hasAttribute("data-danger")).toBe(true);
  expect(panel.get("note-detail").textContent).toBe("No answer from keep.example.");
  expect(panel.button("remove").hidden).toBe(true);
  expect(close).not.toHaveBeenCalled();
});

it.each(["stale", "unconfirmed", "failed_preserved", "failed_pending", "unavailable"])(
  "keeps the link and offers another try when the page's text did not arrive (%s)",
  async (outcome) => {
    const panel = await open({ capture: { outcome } });
    await panel.reaches("failed");
    expect(panel.get("note").textContent).not.toBe("");
    expect(panel.get("note").hasAttribute("data-danger")).toBe(false);
    expect(panel.get("note-tip").hidden).toBe(false);
    expect(panel.get("note-detail").textContent).not.toBe("");
    expect(panel.button("remove").hidden).toBe(false);
    expect(panel.button("update").hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(close).not.toHaveBeenCalled();
  },
);

it("will not offer to save a browser page", async () => {
  const panel = await open({ tab: { id: 7, url: "chrome://extensions/", title: "Extensions" } });
  await panel.reaches("blocked");
  expect(panel.get("title").textContent).toBe("Extensions");
  expect(panel.get("note").textContent).toBe("can’t be saved");
  expect(panel.button("save").disabled).toBe(true);
  expect(panel.requests).toEqual([]);
});

it("goes back to connecting when the server no longer accepts the session", async () => {
  const panel = await open({ server: () => refused(401) });
  await vi.waitFor(() => expect(panel.get("connect").hidden).toBe(false));
  expect(panel.get("page").hidden).toBe(true);
  expect(panel.get("error").textContent).toBe("sign in again to save");
  expect(panel.get<HTMLAnchorElement>("home").hasAttribute("href")).toBe(false);
});

it("masks the password again after visiting settings and clears it when changing servers", async () => {
  const panel = await open({
    server: (request) => request === "GET /instance"
      ? Response.json({
          id: "a".repeat(32),
          epoch: "b".repeat(32),
          protocol: 1,
          setup_required: false,
          capabilities: { narration: false, public_sharing: false, x_threads: false },
          limits: { capture_bytes: 1e6 },
        })
      : refused(401),
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.get("server")));
  panel.get<HTMLFormElement>("connect").requestSubmit();
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.get("email")));
  const password = panel.get<HTMLInputElement>("password");
  password.value = "test passphrase";
  panel.button("show-password").click();
  expect(password.type).toBe("text");
  expect(panel.button("show-password").getAttribute("aria-label")).toBe("Hide password");
  panel.button("settings-toggle").click();
  panel.button("settings-toggle").click();
  expect(password.type).toBe("password");
  expect(password.value).toBe("test passphrase");
  panel.button("change").click();
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.get("server")));
  expect(password.value).toBe("");
});

it("shows what would replace the saved copy, and sends that page if approved", async () => {
  const review = { approval: "a".repeat(64), saved_chars: 5310, text: "Only the teaser." };
  const panel = await open({ capture: { outcome: "review", html: "<p>teaser</p>", review } });
  await vi.waitFor(() => expect(panel.get("review").hidden).toBe(false));
  expect(panel.get("length").textContent).toBe("16 characters · 5,310 in original");
  expect(panel.get("preview").textContent).toBe("Only the teaser.");
  expect(document.activeElement).toBe(panel.get("keep"));

  panel.button("settings-toggle").click();
  expect(panel.get("settings").hidden).toBe(false);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(panel.get("review").hidden).toBe(false);
  expect(document.activeElement).toBe(panel.get("keep"));
  expect(panel.sendMessage).toHaveBeenCalledTimes(1);

  panel.sendMessage.mockResolvedValueOnce({ outcome: "captured" });
  panel.button("replace").click();
  await panel.reaches("saved");
  expect(panel.sendMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ reviewed: { approval: review.approval, html: "<p>teaser</p>" } }),
  );
});
