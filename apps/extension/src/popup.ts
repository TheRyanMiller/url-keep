import type { CaptureRequest, CaptureResult } from "./capture-workflow";
import { ApiError } from "@url-keep/api-client";
import {
  SESSION_KEY,
  QUICK_SAVE_KEY,
  connection,
  permission,
  createClient,
  type Connection,
} from "./settings";
import { serverOrigin, xAddress, type Instance } from "@url-keep/shared";

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const toggle = get<HTMLButtonElement>("settings-toggle");
const quick = get<HTMLInputElement>("quick-save");
const save = get<HTMLButtonElement>("save");
const update = get<HTMLButtonElement>("update");
const remove = get<HTMLButtonElement>("remove");
const signIn = get<HTMLButtonElement>("sign-in");
const password = get<HTMLInputElement>("password");
const showPassword = get<HTMLButtonElement>("show-password");
const error = get("error");
const login = get<HTMLFormElement>("login");
const page = get("page");
const pageTitle = get("title");
const review = get("review");
const settings = get("settings");
const connect = get<HTMLFormElement>("connect");
const server = get<HTMLInputElement>("server");
const home = get<HTMLAnchorElement>("home");

let session: Connection | undefined;
let target: { origin: string; instance: Instance } | undefined;
let tab: { id: number; url: string; title?: string; bookmarkId?: string } | undefined;

// ── The page view ───────────────────────────────────────────────────────────

// What the bar is doing. "failed" is a save that needs another try, whether or not the
// link itself got through.
type PageState =
  | "checking"
  | "blocked"
  | "ready"
  | "working"
  | "saved"
  | "failed"
  | "confirm"
  | "removing";

// A few words in place of the host, with the rest behind an info tip.
type Note = { label: string; detail?: string; danger?: boolean };
type Shown = { state: PageState; note?: Note; animate?: boolean; title?: string };

// The bar names both the available action and the result.
const names: Record<PageState, string> = {
  checking: "checking",
  blocked: "save",
  ready: "save",
  working: "saving",
  saved: "saved",
  failed: "retry",
  confirm: "remove",
  removing: "removing",
};

// A finished save closes the panel by itself, but never under the pointer.
const CLOSE_AFTER = 1400;
const CLOSE_AFTER_LEAVING = 700;
let closeTimer: number | undefined;
let closing = false;
let pointerInside = false;
let usingKeyboard = false;

let shown: Shown = { state: "checking" };
// What a cancelled removal goes back to.
let resting: Shown | undefined;

function setPage(next: Shown) {
  window.clearTimeout(closeTimer);
  closing = false;
  // Settle the styles first, so the progress band starts empty even in the first frame.
  if (next.state === "working") void page.offsetWidth;
  shown = next;
  const { state, note } = next;
  page.dataset.state = state;
  page.toggleAttribute("data-animate", next.animate === true);
  announce("");
  get("save-name").textContent = names[state];
  save.disabled = state !== "ready" && state !== "failed" && state !== "confirm";
  save.setAttribute("aria-busy", String(state === "checking" || state === "working" || state === "removing"));
  save.title = next.title ?? "";
  toggle.disabled = state === "checking" || state === "working" || state === "removing";

  const listed = Boolean(tab?.bookmarkId);
  update.hidden = !(listed && state === "saved");
  remove.hidden = !(listed && ["saved", "failed", "confirm"].includes(state));
  const armed = state === "confirm";
  remove.toggleAttribute("data-open", armed);
  remove.setAttribute("aria-label", armed ? "keep this page" : "remove");
  remove.title = armed ? "Cancel removal" : "Remove from library";

  closeTips();
  get("host").hidden = Boolean(note);
  get("note").setAttribute("role", note?.danger ? "alert" : "status");
  get("note").textContent = note?.label ?? "";
  get("note").toggleAttribute("data-danger", note?.danger === true);
  get("note-detail").textContent = note?.detail ?? "";
  get("note-tip").hidden = !note?.detail;
}

function announce(message: string) {
  get("status").textContent = message;
}

function closeSoon(delay: number) {
  if (usingKeyboard) return;
  closing = true;
  window.clearTimeout(closeTimer);
  if (!pointerInside) closeTimer = window.setTimeout(() => window.close(), delay);
}

document.body.addEventListener("pointerenter", () => {
  pointerInside = true;
  window.clearTimeout(closeTimer);
});
document.body.addEventListener("pointerleave", () => {
  pointerInside = false;
  if (closing) closeSoon(CLOSE_AFTER_LEAVING);
});

function saved(message: string) {
  setPage({ state: "saved", animate: true, title: message });
  announce(message);
  closeSoon(CLOSE_AFTER);
}

function problem(caught: unknown, label: string): Note {
  if (caught instanceof ApiError && caught.status === 0) {
    if (!navigator.onLine) return { label: "you’re offline", danger: true };
    const host = session && new URL(session.origin).host;
    return {
      label: "can’t reach your server",
      detail: host && `No answer from ${host}.`,
      danger: true,
    };
  }
  return { label, detail: caught instanceof Error ? caught.message : undefined, danger: true };
}

// The link is in the list, but this tab's text did not make it there.
function captureNote(
  outcome: Exclude<CaptureResult["outcome"], "review" | "captured" | "unchanged">,
  kept: boolean,
): Note {
  switch (outcome) {
    case "stale":
      return {
        label: "saved copy changed",
        detail: "The saved copy changed in the meantime. Save again to review it.",
      };
    case "unconfirmed":
      return {
        label: "upload not confirmed",
        detail: "The link is in your list. URL Keep couldn’t confirm that this page’s text arrived.",
      };
    case "failed_preserved":
      return {
        label: "kept the earlier copy",
        detail: "This page’s text couldn’t be saved, so the copy saved before is still there.",
      };
    case "failed_pending":
      return {
        label: "page text not saved",
        detail: "The link is in your list. The server will read the page itself.",
      };
    case "unavailable":
      return kept
        ? {
            label: "kept the earlier copy",
            detail: "This tab couldn’t be read, so the copy saved before is still there.",
          }
        : {
            label: "tab couldn’t be read",
            detail: "The link is in your list. The server will read the page itself.",
          };
  }
}

// ── Views ───────────────────────────────────────────────────────────────────

function show(view: HTMLElement) {
  window.clearTimeout(closeTimer);
  closing = false;
  closeTips();
  error.textContent = "";
  if (view !== login) revealPassword(false);
  for (const section of [login, page, settings, connect, review]) section.hidden = view !== section;
  const open = view === settings;
  toggle.toggleAttribute("data-open", open);
  toggle.setAttribute("aria-label", open ? "back" : "settings");
  toggle.title = open ? "Back" : "Settings";
  // The page view waits until it knows which page it is about.
  if (view !== page) arrive();
  if (view === connect) server.focus();
}

// The panel opens at the size of its usual view and fills in at once, complete.
function arrive() {
  // Settle the first state while transitions are off, so it does not fade in.
  void document.body.offsetWidth;
  document.body.classList.remove("booting");
}

// Keep the full text available on hover when a title or address is clipped.
function label(element: HTMLElement, text: string) {
  element.textContent = text;
  element.title = text;
}

function displayConnection(current: Connection) {
  session = current;
  label(get("email-address"), current.email);
  label(get("account-server"), new URL(current.origin).host);
  get("account").hidden = false;
  home.href = current.origin;
  home.title = "Open your reading list";
}

async function disconnect() {
  const origin = session?.origin ?? target?.origin;
  session = undefined;
  target = undefined;
  await chrome.storage.local.remove(SESSION_KEY);
  if (origin) await chrome.permissions.remove(permission(origin)).catch(() => false);
  get("account").hidden = true;
  home.removeAttribute("href");
  home.removeAttribute("title");
  login.reset();
  show(connect);
}

async function createStoredClient() {
  if (!session) throw new Error("Sign in again.");
  const current = await connection(session.id);
  return createClient(current.origin, current.token);
}

// A session the server no longer accepts goes back to the start.
async function signedOut(caught: unknown) {
  if (!(caught instanceof ApiError && caught.status === 401 && login.hidden)) return false;
  await disconnect();
  error.textContent = "sign in again to save";
  return true;
}

async function formError(caught: unknown) {
  if (await signedOut(caught)) return;
  error.textContent =
    caught instanceof ApiError && caught.status === 0
      ? navigator.onLine
        ? "can’t reach that server"
        : "you’re offline"
      : caught instanceof Error
        ? caught.message
        : "couldn’t connect to URL Keep";
}

// ── Saving ──────────────────────────────────────────────────────────────────

async function metadata(id: number, url: string) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: id },
    func: () => {
      const meta = (key: string) =>
        document.querySelector<HTMLMetaElement>(`meta[property="${key}"]`)?.content.trim();
      const image = meta("og:image");
      const resolved =
        image && URL.canParse(image, location.href) ? new URL(image, location.href) : null;
      return {
        url: location.href,
        title: document.title.trim().slice(0, 300) || undefined,
        site_name: meta("og:site_name")?.slice(0, 120) || undefined,
        image_url: resolved?.protocol === "https:" ? resolved.href : undefined,
      };
    },
  });
  return result?.result?.url === url ? result.result : undefined;
}

async function savePage() {
  if (!tab) return;
  const { id, url, title } = tab;
  setPage({ state: "working" });
  announce("saving");
  try {
    if (!session) throw new Error("Sign in again.");
    const sessionId = session.id;
    const client = await createStoredClient();
    const x = xAddress(url);
    const meta = x ? undefined : await metadata(id, url).catch(() => undefined);
    const { item, outcome } = await client.saveBookmark({
      url,
      saved_via: "extension",
      title: meta?.title || title?.trim().slice(0, 300) || undefined,
      image_url: meta?.image_url,
      site_name: meta?.site_name,
    });
    tab.bookmarkId = item.bookmark.id;
    if (x) {
      saved("saved to X");
    } else if (outcome === "link_saved") {
      saved(item.bookmark.bucket === "videos" ? "video saved" : "link saved");
    } else {
      await upload({
        sessionId,
        tabId: id,
        bookmarkId: item.bookmark.id,
        url,
        base: outcome === "preserved" ? item.article?.id : undefined,
      });
    }
  } catch (caught) {
    if (await signedOut(caught)) return;
    setPage({ state: "failed", note: problem(caught, "couldn’t save") });
  }
}

async function upload(request: CaptureRequest) {
  show(page);
  setPage({ state: "working" });
  const result: CaptureResult = (await chrome.runtime
    .sendMessage({ action: "capture", ...request })
    .catch(() => null)) ?? { outcome: "unconfirmed" };
  switch (result.outcome) {
    case "review": {
      const { text, saved_chars, approval } = result.review;
      show(review);
      toggle.disabled = false;
      get("length").textContent =
        `${text.length.toLocaleString()} characters · ${saved_chars.toLocaleString()} in original`;
      get("preview").textContent = text;
      get("keep").onclick = () => window.close();
      get("replace").onclick = () =>
        void upload({ ...request, reviewed: { approval, html: result.html } });
      get("keep").focus();
      return;
    }
    case "captured":
      return saved("page saved");
    case "unchanged":
      return saved("page already saved");
    default:
      setPage({ state: "failed", note: captureNote(result.outcome, Boolean(request.base)) });
  }
}

async function removePage() {
  if (!tab?.bookmarkId) return;
  const before = resting ?? { state: "saved" };
  setPage({ state: "removing" });
  try {
    const client = await createStoredClient();
    await client.deleteBookmark(tab.bookmarkId).catch((caught) => {
      // Already gone is gone.
      if (!(caught instanceof ApiError && caught.status === 404)) throw caught;
    });
    tab.bookmarkId = undefined;
    setPage({ state: "ready" });
    announce("removed");
  } catch (caught) {
    if (await signedOut(caught)) return;
    setPage({ state: before.state, note: problem(caught, "couldn’t remove") });
  }
}

async function openPage(autoSave: boolean) {
  show(page);
  tab = undefined;
  // One-click save has nothing to look up first, so its bar starts out working.
  setPage({ state: autoSave ? "working" : "checking" });
  try {
    const [current] = await chrome.tabs
      .query({ active: true, currentWindow: true })
      .finally(arrive);
    const name = current?.title?.trim();
    if (!current?.id || !current.url || !/^https?:\/\//i.test(current.url)) {
      label(pageTitle, name || "This tab");
      setPage({
        state: "blocked",
        note: { label: "can’t be saved", detail: "URL Keep saves web pages. Open one to save it." },
      });
      return;
    }
    tab = { id: current.id, url: current.url, title: current.title };
    const host = new URL(tab.url).hostname.replace(/^www\./, "");
    label(pageTitle, name || host);
    label(get("host"), name ? host : "");
    if (autoSave) {
      await savePage();
      return;
    }
    const client = await createStoredClient();
    const { item } = await client.getBookmarkByUrl(tab.url);
    tab.bookmarkId = item.id;
    setPage({ state: "saved", title: "In your reading list" });
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) return setPage({ state: "ready" });
    if (await signedOut(caught)) return;
    setPage({
      state: tab ? "ready" : "blocked",
      note: problem(caught, "couldn’t check this page"),
    });
  }
}

save.onclick = () => void (shown.state === "confirm" ? removePage() : savePage());
update.onclick = () => void savePage();
// Removing takes two presses in two places: the trash arms the bar, the bar removes.
remove.onclick = () => {
  if (!tab?.bookmarkId) return;
  if (shown.state === "confirm") return setPage(resting ?? { state: "saved" });
  resting = { ...shown, animate: false };
  setPage({ state: "confirm" });
  announce("Remove from library? Press Escape to cancel.");
};

// ── Connecting ──────────────────────────────────────────────────────────────

function revealPassword(visible: boolean) {
  password.type = visible ? "text" : "password";
  showPassword.toggleAttribute("data-open", visible);
  showPassword.setAttribute("aria-label", visible ? "Hide password" : "Show password");
}

showPassword.onclick = () => revealPassword(password.type === "password");
get("change").onclick = () => void disconnect();
connect.onsubmit = async (event) => {
  event.preventDefault();
  error.textContent = "";
  const button = connect.querySelector("button")!;
  button.disabled = true;
  toggle.disabled = true;
  try {
    const origin = serverOrigin(server.value);
    const grant = permission(origin);
    if (!(await chrome.permissions.request(grant)))
      throw new Error("Allow access to your server to connect.");
    try {
      const instance = await createClient(origin).instance();
      if (instance.setup_required) throw new Error("Open this server in a browser to finish setup.");
      target = { origin, instance };
      label(get("destination"), new URL(origin).host);
      show(login);
      get("email").focus();
    } catch (error) {
      await chrome.permissions.remove(grant);
      throw error;
    }
  } catch (caught) {
    await formError(caught);
  } finally {
    button.disabled = false;
    toggle.disabled = false;
  }
};

login.onsubmit = async (event) => {
  event.preventDefault();
  error.textContent = "";
  signIn.disabled = true;
  toggle.disabled = true;
  try {
    if (!target) throw new Error("Connect to a server first.");
    const { origin, instance } = target;
    const client = createClient(origin);
    const response = await client.login({
      email: get<HTMLInputElement>("email").value.trim(),
      password: password.value,
      client_name: "browser extension",
    });
    login.reset();
    const next = {
      origin,
      id: crypto.randomUUID(),
      email: response.user.email,
      token: response.token,
      captureBytes: instance.limits.capture_bytes,
    };
    await chrome.storage.local.set({ [SESSION_KEY]: next });
    displayConnection(next);
    await openPage(false);
  } catch (caught) {
    await formError(caught);
  } finally {
    signIn.disabled = false;
    // The page view decides for itself once it is showing.
    if (page.hidden) toggle.disabled = false;
  }
};

// ── Settings ────────────────────────────────────────────────────────────────

let returnToReview = false;
toggle.onclick = () => {
  if (settings.hidden) {
    returnToReview = !review.hidden;
    show(settings);
  } else if (!session) show(target ? login : connect);
  else if (returnToReview) {
    show(review);
    get("keep").focus();
  } else void openPage(false);
};
quick.onchange = () => void chrome.storage.local.set({ [QUICK_SAVE_KEY]: quick.checked });
get("sign-out").onclick = async () => {
  const client = await createStoredClient().catch(() => undefined);
  await client?.logout().catch(() => {});
  await disconnect();
};

// ── Info tips ───────────────────────────────────────────────────────────────

// Detail that would crowd the panel, kept one hover, focus or click away.
const tips = [...document.querySelectorAll<HTMLElement>(".info-tip")].map((root) => {
  const trigger = root.querySelector("button")!;
  const bubble = root.querySelector<HTMLElement>(".info-tip-bubble")!;
  let hovered = false;
  let pinned = false;
  const render = () => {
    const open = hovered || pinned;
    trigger.setAttribute("aria-expanded", String(open));
    bubble.hidden = !open;
    if (!open) return;
    // Centered on its icon, then pulled back inside the panel, on the side with more room.
    const edge = 10;
    const anchor = trigger.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = bubble;
    const centered = anchor.left + anchor.width / 2 - width / 2;
    const above = anchor.top > window.innerHeight - anchor.bottom;
    bubble.style.left = `${Math.max(edge, Math.min(centered, window.innerWidth - edge - width))}px`;
    bubble.style.top = `${above ? Math.max(0, anchor.top - height) : anchor.bottom}px`;
  };
  const close = () => {
    hovered = pinned = false;
    render();
  };
  root.addEventListener("pointerenter", () => {
    hovered = true;
    render();
  });
  root.addEventListener("pointerleave", () => {
    hovered = false;
    render();
  });
  trigger.addEventListener("click", () => {
    pinned = !pinned;
    render();
  });
  trigger.addEventListener("focus", () => {
    if (!trigger.matches(":focus-visible")) return;
    hovered = true;
    render();
  });
  trigger.addEventListener("blur", close);
  return close;
});

function closeTips() {
  for (const close of tips) close();
}

document.body.onkeydown = (event) => {
  // Leave the panel open for someone reaching the page actions by keyboard.
  if (event.key === "Tab") {
    usingKeyboard = true;
    closing = false;
    window.clearTimeout(closeTimer);
  }
  if (event.key !== "Escape") return;
  if (document.querySelector('.info-tip-trigger[aria-expanded="true"]')) closeTips();
  else if (!settings.hidden) toggle.click();
  else if (!page.hidden && shown.state === "confirm") remove.click();
  else return;
  event.preventDefault();
};

// ── Start ───────────────────────────────────────────────────────────────────

async function init() {
  const stored = await chrome.storage.local.get([SESSION_KEY, QUICK_SAVE_KEY]);
  quick.checked = stored[QUICK_SAVE_KEY] !== false;
  const current = stored[SESSION_KEY] as Connection | undefined;
  if (!current) return show(connect);
  server.value = current.origin;
  if (!(await chrome.permissions.contains(permission(current.origin)))) return disconnect();
  displayConnection(current);
  await openPage(quick.checked);
}
void init().catch((caught) => {
  show(connect);
  return formError(caught);
});
