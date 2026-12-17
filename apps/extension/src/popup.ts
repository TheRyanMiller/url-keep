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
const remove = get<HTMLButtonElement>("remove");
const signOut = get<HTMLButtonElement>("sign-out");
const signIn = get<HTMLButtonElement>("sign-in");
const error = get("error");
const domain = get("domain");
const login = get<HTMLFormElement>("login");
const page = get("page");
const review = get("review");
const settings = get("settings");

const connect = get<HTMLFormElement>("connect");
const server = get<HTMLInputElement>("server");
let session: Connection | undefined;
let target: { origin: string; instance: Instance } | undefined;

function displayConnection(current: Connection) {
  session = current;
  signOut.hidden = false;
  get("account").textContent = current.email + " · " + current.origin;
  get<HTMLAnchorElement>("home").href = current.origin;
  get<HTMLAnchorElement>("open-app").href = current.origin;
}

async function disconnect() {
  const origin = session?.origin ?? target?.origin;
  session = undefined;
  target = undefined;
  await chrome.storage.local.remove(SESSION_KEY);
  if (origin) await chrome.permissions.remove(permission(origin)).catch(() => false);
  signOut.hidden = true;
  get("account").textContent = "";
  get("home").removeAttribute("href");
  login.reset();
  show(connect);
}

async function createStoredClient() {
  if (!session) throw new Error("Sign in again.");
  const current = await connection(session.id);
  return createClient(current.origin, current.token);
}
let tab: { id: number; url: string; title?: string; bookmarkId?: string } | undefined;
let closeTimer: number | undefined;
let armed = false;

function show(view: HTMLElement) {
  window.clearTimeout(closeTimer);
  armed = false;
  remove.textContent = "remove";
  error.textContent = "";
  for (const section of [login, page, settings, connect, review]) section.hidden = view !== section;
  toggle.textContent = view === settings ? "back" : "settings";
  toggle.setAttribute("aria-expanded", String(view === settings));
}

async function handleError(caught: unknown) {
  if (caught instanceof ApiError && caught.status === 401 && login.hidden) {
    await disconnect();
    error.textContent = "sign in again to save";
    return;
  }
  error.textContent = caught instanceof Error ? caught.message : "couldn’t connect to URL Keep";
}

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
  window.clearTimeout(closeTimer);
  save.disabled = true;
  toggle.disabled = true;
  remove.hidden = true;
  save.textContent = "saving…";
  error.textContent = "";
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
      saved(item.bookmark.x?.enabled ? "✓ saved to X reader" : "✓ X link saved");
    } else if (outcome === "link_saved") {
      saved(item.bookmark.bucket === "videos" ? "✓ video saved" : "✓ link saved");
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
    save.disabled = false;
    save.textContent = "retry save";
    await handleError(caught);
  } finally {
    toggle.disabled = false;
  }
}

function saved(message: string) {
  save.textContent = message;
  remove.hidden = false;
  closeTimer = window.setTimeout(() => window.close(), 1350);
}

async function upload(request: CaptureRequest) {
  show(page);
  toggle.disabled = true;
  save.textContent = request.reviewed ? "replacing…" : "saving page…";
  const result: CaptureResult = (await chrome.runtime
    .sendMessage({ action: "capture", ...request })
    .catch(() => null)) ?? { outcome: "unconfirmed" };
  toggle.disabled = false;
  switch (result.outcome) {
    case "review": {
      const { text, saved_chars, approval } = result.review;
      show(review);
      get("length").textContent = `${text.length} characters · saved ${saved_chars}`;
      get("preview").textContent = text;
      get("keep").onclick = () => window.close();
      get("replace").onclick = () =>
        void upload({ ...request, reviewed: { approval, html: result.html } });
      get("keep").focus();
      return;
    }
    case "captured":
      return saved("✓ page saved");
    case "unchanged":
      return saved("✓ page already saved");
    case "stale":
      error.textContent = "The copy changed. Save again to review.";
      break;
    case "unconfirmed":
      error.textContent = "Link saved. Couldn’t confirm page upload.";
      break;
    case "failed_preserved":
      error.textContent = "Page capture failed. Kept saved copy.";
      break;
    case "failed_pending":
      error.textContent = "Page capture failed. The server will try the link.";
      break;
    case "unavailable":
      error.textContent = request.base
        ? "Page unavailable. Kept saved copy."
        : "Page unavailable. The server will try the link.";
      break;
  }
  save.disabled = false;
  save.textContent = "retry save";
}

async function openPage(autoSave: boolean) {
  show(page);
  tab = undefined;
  save.disabled = true;
  remove.hidden = true;
  toggle.disabled = true;
  save.textContent = "checking…";
  try {
    const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!current?.id || !current.url || !/^https?:\/\//i.test(current.url)) {
      domain.textContent = "open a webpage to save it";
      save.textContent = "unavailable";
      return;
    }
    tab = { id: current.id, url: current.url, title: current.title };
    domain.textContent = new URL(tab.url).hostname;
    if (autoSave) {
      await savePage();
      return;
    }
    const client = await createStoredClient();
    const { item } = await client.getBookmarkByUrl(tab.url);
    tab.bookmarkId = item.id;
    remove.hidden = false;
    save.textContent = item.bucket === "videos" ? "update saved video" : "update saved page";
    save.disabled = false;
  } catch (caught) {
    if (!(caught instanceof ApiError && caught.status === 404)) await handleError(caught);
    save.disabled = !tab;
    save.textContent = "save";
  } finally {
    toggle.disabled = false;
  }
}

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
      get("destination").textContent = origin;
      show(login);
    } catch (error) {
      await chrome.permissions.remove(grant);
      throw error;
    }
  } catch (caught) {
    await handleError(caught);
  } finally {
    button.disabled = false;
    toggle.disabled = false;
  }
};

login.onsubmit = async (event) => {
  event.preventDefault();
  signIn.disabled = true;
  toggle.disabled = true;
  try {
    if (!target) throw new Error("Connect to a server first.");
    const { origin, instance } = target;
    const client = createClient(origin);
    const response = await client.login({
      email: get<HTMLInputElement>("email").value.trim(),
      password: get<HTMLInputElement>("password").value,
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
    await handleError(caught);
  } finally {
    signIn.disabled = false;
    toggle.disabled = false;
  }
};

save.onclick = () => void savePage();
remove.onclick = async () => {
  if (!tab?.bookmarkId) return;
  window.clearTimeout(closeTimer);
  if (!armed) {
    armed = true;
    remove.textContent = "confirm removal";
    return;
  }
  remove.disabled = save.disabled = toggle.disabled = true;
  try {
    const client = await createStoredClient();
    await client.deleteBookmark(tab.bookmarkId);
    await openPage(false);
  } catch (caught) {
    await handleError(caught);
  } finally {
    remove.disabled = toggle.disabled = false;
    save.disabled = !tab;
  }
};

toggle.onclick = () => {
  if (settings.hidden) show(settings);
  else if (signOut.hidden) show(target ? login : connect);
  else void openPage(false);
};
quick.onchange = () => void chrome.storage.local.set({ [QUICK_SAVE_KEY]: quick.checked });
signOut.onclick = async () => {
  const client = await createStoredClient();
  await client.logout().catch(() => {});
  await disconnect();
};

async function init() {
  const stored = await chrome.storage.local.get([SESSION_KEY, QUICK_SAVE_KEY]);
  quick.checked = stored[QUICK_SAVE_KEY] !== false;
  const current = stored[SESSION_KEY] as Connection | undefined;
  signOut.hidden = true;
  if (!current) return show(connect);
  server.value = current.origin;
  if (!(await chrome.permissions.contains(permission(current.origin)))) return disconnect();
  displayConnection(current);
  await openPage(quick.checked);
}
void init().catch(handleError);
