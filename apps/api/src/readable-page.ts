import { Readability } from "@mozilla/readability";
import type { ArticleFailureCode } from "@url-keep/shared";
import { parseHTML } from "linkedom";
import { hiddenByLayout, preparePage, removeNavigationFooters } from "./article-cleanup";
import { readAccessMarkers, type AccessMarkers } from "./completeness";
import { collectFootnotes } from "./footnotes";

// The same document pipeline handles both server fetches and browser captures.
// Read metadata and collect note targets before narrowing the page to the story.
const SCOPED_ARTICLE_MIN_TEXT_CHARS = 500;
const NON_BODY_ROOT_TAGS = new Set([
  "BASE",
  "HEAD",
  "BODY",
  "LINK",
  "META",
  "NOSCRIPT",
  "SCRIPT",
  "STYLE",
  "TITLE",
]);

type ExtractionMetadata = {
  author: string | null;
  imageUrls: string[];
  publishedDate: string | null;
  siteName: string | null;
  access: AccessMarkers;
  clipped?: boolean;
  headline?: string;
  // Runs a script but carries none of the marks of a published page.
  gate: boolean;
};

// Any of these says a document is a published page. A bot check or sign-in gate that stands
// in for the page has none of them: only a script and a line or two of instructions. Sites
// that refuse with a 401 or 403 status are caught before extraction.
const PAGE_MARKS = [
  'meta[property^="og:"]',
  'meta[name^="twitter:"]',
  'meta[property^="article:"]',
  'meta[name="description"]',
  'link[rel~="canonical"]',
  'script[type="application/ld+json"]',
  "h1",
  "article",
  "main",
  "time",
].join(", ");

export class ExtractionFailure extends Error {
  constructor(
    readonly reason: ArticleFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ExtractionFailure";
  }
}

export function cleanOptionalText(
  value: string | null | undefined,
  maxChars = Number.POSITIVE_INFINITY,
): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, maxChars) : null;
}

function firstMetaContent(document: Document, selectors: string[]): string | null {
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    const value = cleanOptionalText(element?.getAttribute("content") ?? null);
    if (value) {
      return value;
    }
  }
  return null;
}

function visibleDate(element: Element) {
  if (element.closest('nav, figure, blockquote, template, [aria-hidden="true"], [role=navigation]'))
    return false;
  const link = element.closest("a");
  if (link && link.textContent?.trim() !== element.textContent?.trim()) return false;
  // A byline can be a list or an article footer too. Reject actual cards,
  // including a time placed next to a linked headline rather than inside it.
  const box = element.closest('li, aside, footer, [class*="related" i], [class*="recommend" i]');
  if (box?.querySelector("h2, h3, h4, h5, h6, article, nav, a img")) return false;
  if (box?.matches("aside, footer") && !box.closest("article") && !element.matches('[itemprop="datePublished"]'))
    return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (hiddenByLayout(node)) return false;
  }
  return true;
}

// Never guess month/day order or roll an invalid day into the following month.
function calendarDay(label: string, lang: string) {
  let iso = label;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const match = /^(?:(\p{L}+)\.? (\d{1,2}),?|(\d{1,2})\.? (?:de )?(\p{L}+)\.?)(?: de)? (\d{4})$/iu.exec(label);
    if (!match) return null;
    const name = (match[1] ?? match[4]).toLowerCase();
    const day = match[2] ?? match[3];
    let number = 0;
    try {
      for (const month of ["long", "short"] as const) {
        const format = new Intl.DateTimeFormat(lang, { day: "numeric", month, calendar: "gregory", timeZone: "UTC" });
        for (let i = 0; i < 12; i++) {
          const value = format.formatToParts(Date.UTC(2000, i, 1)).find(p => p.type === "month")?.value;
          if (value?.toLowerCase().replace(/\.$/, "") === name) number = i + 1;
        }
        if (number) break;
      }
    } catch { return null; }
    if (!number) return null;
    iso = [match[5], String(number).padStart(2, "0"), day.padStart(2, "0")].join("-");
  }
  const stamp = Date.parse(iso);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().startsWith(iso) ? iso : null;
}

// Some publishers put a plain dateline in the headline block. The only
// machine-readable times on the page can belong to the recommended stories.
function headlineDate(document: Document) {
  const titles = document.querySelectorAll('article h1, main h1, [role="main"] h1');
  if (titles.length !== 1 || !visibleDate(titles[0])) return null;
  let box = titles[0].parentElement;
  while (box && box.childElementCount === 1) box = box.parentElement;
  if (!box || (box.textContent?.length ?? 0) > 500 || box.querySelector("h2, h3, blockquote, form")) return null;
  const dates = new Set<string>();
  for (const node of box.querySelectorAll("p, span, time")) {
    if (node.childElementCount || node.closest("h1, a") || !visibleDate(node) ||
        !(node.matches('time, [itemprop="datePublished"]') || /(?:^|[\s_-])(?:meta|dateline|date|published|pubdate)(?:$|[\s_-])/i.test(node.className))) continue;
    const date = calendarDay(node.textContent?.trim().replace(/\s+/g, " ") ?? "", node.closest("[lang]")?.getAttribute("lang") || "en");
    if (date) dates.add(date);
  }
  return dates.size === 1 ? [...dates][0] : null;
}

function readPublishedDate(document: Document): string | null {
  const published = firstMetaContent(document, [
    'meta[property="article:published_time"]',
    'meta[name="article:published_time"]',
    'meta[property="og:published_time"]',
    'meta[name="pubdate"]',
    'meta[name="publish-date"]',
    'meta[name="date"]',
    'head meta[itemprop="datePublished"]',
  ]);
  if (published) return published;
  for (const meta of document.querySelectorAll('meta[itemprop="datePublished"]')) {
    const date = cleanOptionalText(meta.getAttribute("content"));
    if (date && visibleDate(meta)) return date;
  }
  let updated: string | null = null;
  for (const time of document.querySelectorAll("time")) {
    const date = cleanOptionalText(time.getAttribute("datetime") ?? time.getAttribute("dateTime"));
    if (!date || !visibleDate(time)) continue;
    if (time.matches('[itemprop="dateModified"], .updated')) updated ??= date;
    else return date;
  }
  return headlineDate(document) ?? updated;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readJsonLdImageValue(value: unknown): string | null {
  if (typeof value === "string") {
    return cleanOptionalText(value);
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const image = readJsonLdImageValue(item);
      if (image) return image;
    }
    return null;
  }

  if (!isJsonObject(value)) {
    return null;
  }

  return cleanOptionalText(
    typeof value.url === "string"
      ? value.url
      : typeof value.contentUrl === "string"
        ? value.contentUrl
        : null,
  );
}

function readJsonLdArticleImage(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const image = readJsonLdArticleImage(item);
      if (image) return image;
    }
    return null;
  }

  if (!isJsonObject(value)) {
    return null;
  }

  const rawTypes = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
  const isArticle = rawTypes.some(
    (type) => typeof type === "string" && (type === "BlogPosting" || type.endsWith("Article")),
  );

  if (isArticle) {
    const image = readJsonLdImageValue(value.image ?? value.thumbnailUrl);
    if (image) return image;
  }

  return readJsonLdArticleImage(value["@graph"]);
}

function readJsonLdImage(document: Document): string | null {
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const image = readJsonLdArticleImage(JSON.parse(script.textContent ?? ""));
      if (image) return image;
    } catch {
      // Ignore malformed publisher metadata and continue to the next block.
    }
  }
  return null;
}

function readExtractionImageUrls(document: Document): string[] {
  const selectors = [
    'meta[property="og:image:secure_url"]',
    'meta[property="og:image"]',
    'meta[name="og:image"]',
    'meta[name="twitter:image"]',
    'meta[property="twitter:image"]',
  ];
  const candidates = selectors.flatMap((selector) => {
    const value = firstMetaContent(document, [selector]);
    return value ? [value] : [];
  });
  const jsonLdImage = readJsonLdImage(document);
  if (jsonLdImage) candidates.push(jsonLdImage);
  return candidates;
}

function readExtractionMetadata(document: Document): ExtractionMetadata {
  return {
    author: firstMetaContent(document, [
      'meta[name="author"]',
      'meta[property="author"]',
      'meta[name="parsely-author"]',
    ]),
    imageUrls: readExtractionImageUrls(document),
    publishedDate: readPublishedDate(document),
    siteName: firstMetaContent(document, [
      'meta[property="og:site_name"]',
      'meta[name="application-name"]',
    ]),
    access: readAccessMarkers(document),
    gate:
      !document.querySelector(PAGE_MARKS) &&
      !!document.querySelector('script:not([type="application/ld+json"])'),
  };
}

// Prefer an unambiguous semantic article boundary over scoring the entire page shell.
// Ambiguous documents keep the whole-document Readability path.
export function scopeDocumentToSingleArticle(document: Document): boolean {
  const articles = [...document.querySelectorAll("article")].filter(article => {
    for (let el: Element | null = article; el; el = el.parentElement) {
      if (el.matches('[aria-hidden="true"], template') || hiddenByLayout(el)) return false;
    }
    return true;
  });
  const substantial = articles.filter(article => {
    const text = article.textContent?.replace(/\s+/g, " ").trim() ?? "";
    if (text.length < SCOPED_ARTICLE_MIN_TEXT_CHARS) return false;
    if (!article.querySelector("script, style, template")) return true;
    const visible = article.cloneNode(true) as Element;
    for (const node of visible.querySelectorAll("script, style, template")) node.remove();
    return (visible.textContent?.replace(/\s+/g, " ").trim().length ?? 0) >= SCOPED_ARTICLE_MIN_TEXT_CHARS;
  });
  const candidates = substantial.filter(article => article.querySelector("h1"));
  // A short report may be the only story among a collection of account
  // dialogs marked up as articles. Require two independent matches.
  if (!candidates.length && articles.length > 1) {
    const title = firstMetaContent(document, ['meta[property="og:title"]']);
    const description = firstMetaContent(document, ['meta[name="description"]', 'meta[property="og:description"]']);
    if (title && description && description.length >= 100) {
      const matches = articles.filter(a => a.closest("main") && a.querySelector("h1")?.textContent?.trim() === title &&
        [...a.querySelectorAll("p")].some(p => p.textContent?.trim().replace(/\s+/g, " ") === description));
      if (matches.length === 1) candidates.push(matches[0]);
    }
  }
  // A headline may be in a sibling header. A unique schema.org article
  // body is stronger evidence than an enclosing layout sidebar.
  if (!candidates.length && substantial.length === 1 &&
      substantial[0].querySelector('[itemprop~="articleBody"]')?.querySelector("p")) candidates.push(substantial[0]);
  // Some feeds use the same headline level for the full story and each
  // neighboring card. Require a marked headline and a single clear body.
  if (!candidates.length && substantial.length === 1 && articles.length > 1) {
    const story = substantial[0];
    if (story.querySelector('[itemprop="headline"]') &&
        [...story.querySelectorAll("p")].filter(p => (p.textContent?.trim().length ?? 0) >= 100 && !p.closest("a")).length >= 3 &&
        articles.every(a => a === story || (a.querySelector("h1 a, h2 a, h3 a") && a.querySelectorAll("p").length <= 1))) {
      candidates.push(story);
    }
  }

  if (candidates.length !== 1 || !document.body) {
    return false;
  }

  document.body.replaceChildren(candidates[0].cloneNode(true));
  return true;
}

// Some pages publish just a summary under the headline, followed by a
// much larger feed. Require the page's own title and description to agree
// with visible content, and check for any other prose before scoping it.
function scopeSummary(document: Document, metadata: ExtractionMetadata) {
  const main = document.querySelector("main");
  if (!main || document.querySelector("article") || document.querySelectorAll("main, h1").length !== 2) return;
  const headline = main.querySelector("h1");
  const title = firstMetaContent(document, ['meta[property="og:title"]']);
  const description = firstMetaContent(document, ['meta[name="description"]', 'meta[property="og:description"]']);
  const heading = headline?.textContent?.trim();
  if (!headline || !heading || !title?.includes(heading) || !description || description.length < 70) return;
  const lead = [...main.querySelectorAll("p")].find(p => {
    if (p.closest("a, aside, nav, header, footer, figure, blockquote, table, pre, [hidden], [inert]")) return false;
    const text = p.textContent?.trim().replace(/\s+/g, " ") ?? "";
    return text.length >= 70 && description.includes(text.slice(0, 70));
  });
  if (!lead || main.querySelectorAll("a[href]").length < 5) return;
  let story = headline.parentElement;
  while (story && !story.contains(lead)) story = story.parentElement;
  if (!story || story === main) return;
  // A local show-more/less control may hide a clamped description
  // from screen readers. Keep just the corroborated, plain paragraph,
  // never a hidden container or a form.
  const fold = lead.parentElement;
  const disclosure = fold?.matches('[aria-hidden="true"]') && fold.parentElement?.matches('[class*="clamp" i]') &&
    fold.nextElementSibling?.matches('button[aria-expanded=false]') && !fold.querySelector("form, input, button") &&
    !lead.childElementCount && description.startsWith(lead.textContent!.trim().slice(0, 120)) &&
    metadata.access.accessibleForFree !== false && !metadata.access.checking;
  for (let el: Element | null = lead; el; el = el.parentElement) {
    if (hiddenByLayout(el) || (el.matches('[aria-hidden="true"]') && !(disclosure && el === fold))) return;
  }
  if (disclosure && fold) fold.before(lead);
  if (story.querySelectorAll("a[href]").length > 5) return;
  const rest = document.createElement("div");
  for (let current: Element = story; current !== main; current = current.parentElement!) {
    for (const sibling of current.parentElement!.childNodes) {
      if (sibling !== current) rest.appendChild(sibling.cloneNode(true));
    }
  }
  if (rest.querySelector("pre, table, blockquote, figure, sup, [data-keep-ref], [role=doc-endnotes]") ||
      rest.querySelectorAll("li a p, li time").length < 5) return;
  for (const el of rest.querySelectorAll("script, style, template, nav, button, svg, select, time, a[href], h2, h3, h4, h5, h6"))
    el.remove();
  if (rest.querySelector("img") || (rest.textContent?.replace(/\s+/g, "").length ?? 0) > 40 ||
      [...rest.querySelectorAll("p")].some(p => (p.textContent?.trim().length ?? 0) > 12)) return;
  const paragraphs = story.querySelectorAll("p");
  metadata.clipped = paragraphs.length <= 3 && /(?:…|\.{3})\s*$/.test(paragraphs[paragraphs.length - 1].textContent ?? "");
  if (title.startsWith(heading + " | ")) metadata.headline = heading;
  document.body.replaceChildren(story.cloneNode(true));
}

// An empty, explicit article body surrounded by controls is a loading
// shell. Don't archive its menu or cookie message as a complete story.
function emptyArticleShell(document: Document) {
  const bodies = document.querySelectorAll('div[itemprop~="articleBody"], section[itemprop~="articleBody"]');
  if (bodies.length !== 1 || bodies[0].textContent?.trim() || bodies[0].childElementCount) return false;
  const heading = document.querySelector("h1")?.textContent?.trim().replace(/\s+/g, " ");
  if (!heading) return false;
  const text = new Set<string>();
  for (const p of document.querySelectorAll("p, blockquote, pre, td, div")) {
    if (p.tagName === "DIV" && p.childElementCount) continue;
    if (p.closest('header, footer, nav, aside, figure, form, [class*="caption" i], [hidden], [aria-hidden=true]')) continue;
    const line = p.textContent?.trim().replace(/\s+/g, " ");
    if (line && line !== heading && line.length >= 40) text.add(line);
  }
  return [...text].join(" ").length < 100;
}

function shouldMoveTopLevelNodeToBody(node: ChildNode): boolean {
  if (node.nodeType === 1) {
    return !NON_BODY_ROOT_TAGS.has((node as Element).tagName);
  }

  if (node.nodeType === 3) {
    return Boolean(node.textContent?.trim());
  }

  return false;
}

// Linkedom's head and body getters create empty elements if metadata or
// stray prose precedes the real ones. Establish the order before reading
// either getter. Keep fragments and pre/post-body prose in source order.
function normalizeDocumentForReadability(document: Document) {
  let root = document.documentElement;
  if (!root || root.tagName !== "HTML") {
    const fragment = [...document.childNodes].filter(n => n.nodeType === 1 || n.nodeType === 3);
    root = document.createElement("html");
    document.appendChild(root);
    for (const node of fragment) root.appendChild(node);
  }
  const children = [...root.childNodes];
  const head = [...root.children].find(el => el.tagName === "HEAD") ?? document.createElement("head");
  const body = [...root.children].find(el => el.tagName === "BODY") ?? document.createElement("body");
  if (root.firstElementChild !== head) root.prepend(head);
  if (head.nextElementSibling !== body) head.after(body);
  let before = body.firstChild;
  for (const node of children) {
    if (node === head) continue;
    if (node === body) {
      before = null;
    } else if (shouldMoveTopLevelNodeToBody(node) || node.nodeName === "BODY") {
      body.insertBefore(node, before);
    } else if (node.nodeType === 1) {
      head.appendChild(node);
    }
  }
  // Pasted full documents inside an article are ordinary content in a
  // browser. Extra document roots confuse Readability's ancestor search.
  for (const nested of document.querySelectorAll("body html, body body")) {
    if (nested.attributes.length || nested.querySelector("head")) continue;
    while (nested.firstChild) nested.before(nested.firstChild);
    nested.remove();
  }
}

// Readability penalizes "scroll", "share", "media" and similar tokens in
// class names and IDs. A scroll offset positions a section for a jump link.
// An ID made from the heading itself describes its subject, not a widget.
// Resolve note targets first. Leave all other class and ID signals intact.
function prepareSectionHeadings(document: Document) {
  const offset = /(?:^|:)!?-?scroll-(?:[mp][trblxyse]?|margin|padding)(?:-|$)/i;
  for (const element of document.querySelectorAll('[class*="scroll" i]')) {
    for (const name of [...element.classList]) {
      if (offset.test(name)) element.classList.remove(name);
    }
  }
  for (const heading of document.querySelectorAll("h2, h3, h4, h5, h6")) {
    if (heading.closest("nav, aside, header, footer, figure, li, form, a, [hidden], [aria-hidden=true]") ||
        heading.querySelector("a, button, input, img")) continue;
    const slug = heading.textContent?.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join("-");
    if (!slug?.includes("-") || slug.length > 180) continue;
    let box = heading;
    const anchors = [];
    for (;;) {
      if (box.id?.toLowerCase().replace(/_/g, "-") === slug) anchors.push(box);
      const parent = box.parentElement;
      if (parent?.tagName !== "DIV" || parent.childElementCount !== 1 ||
          parent.textContent?.trim() !== box.textContent?.trim()) break;
      box = parent;
    }
    const next = box.nextElementSibling;
    if (!anchors.length || !next) continue;
    const paragraph = next.matches("p") ? next : next.querySelector("p");
    if (paragraph && !paragraph.closest("nav, aside, footer, li, a") &&
        (paragraph.textContent?.trim().length ?? 0) >= 80) {
      for (const anchor of anchors) anchor.removeAttribute("id");
    }
  }
}

function readArticle(document: Document) {
  const reader = new Readability(document, { serializer: node => node as Element });
  // Each TD is normally scored like a paragraph. A large appendix can
  // win the entire page. Keep all its cells for rendering, but let the
  // surrounding prose choose the story. Limit this to the current parser
  // instance, and fall back to normal scoring if the option disappears.
  if ([...document.querySelectorAll("table")].some(table => table.querySelectorAll("td").length >= 100) &&
      [...document.querySelectorAll("p")].filter(p =>
        !p.closest("table, nav, aside, footer, [hidden]") && (p.textContent?.trim().length ?? 0) >= 100).length >= 5) {
    if ("DEFAULT_TAGS_TO_SCORE" in reader && Array.isArray(reader.DEFAULT_TAGS_TO_SCORE)) {
      reader.DEFAULT_TAGS_TO_SCORE = reader.DEFAULT_TAGS_TO_SCORE.filter(tag => tag !== "TD");
    }
  }
  return reader.parse();
}

// Readability may leave a standfirst behind with the masthead. Only
// recover a visible, plain-text introduction from this article's header,
// never copy a description out of metadata into the story.
function headerIntroduction(document: Document) {
  if (document.querySelectorAll("article").length !== 1) return null;
  const description = firstMetaContent(document, ['meta[name="description"]', 'meta[property="og:description"]']);
  for (const line of document.querySelectorAll("article header p, article header div, article header [itemprop=description]")) {
    if (line.childElementCount || line.closest('nav, aside, figure, figcaption, form, a, [hidden], [aria-hidden=true], [inert]') ||
        line.closest("article section header")) continue;
    const text = line.textContent?.trim().replace(/\s+/g, " ") ?? "";
    if (text.length < 60 || text.length > 480 || (text !== description &&
        !line.matches('[itemprop=description]') && !/\b(?:standfirst|teaser-text)\b/i.test(line.className))) continue;
    let visible = true;
    for (let el: Element | null = line; el; el = el.parentElement) if (hiddenByLayout(el)) visible = false;
    if (visible) return text;
  }
  return null;
}

export function parseReadableDocument(html: string, cleanup: boolean, base: URL): {
  notes: ReturnType<typeof collectFootnotes>;
  metadata: ExtractionMetadata;
  introduction: string | null;
  readable: ReturnType<Readability<Element>["parse"]>;
} {
  let document: Document;

  try {
    ({ document } = parseHTML(html));
    normalizeDocumentForReadability(document);
  } catch {
    throw new ExtractionFailure("parse_error", "HTML parse failed");
  }

  const metadata = readExtractionMetadata(document);
  if (cleanup) preparePage(document);
  const notes = cleanup ? collectFootnotes(document, base) : new Map();
  if (cleanup) {
    removeNavigationFooters(document);
    if (emptyArticleShell(document)) throw new ExtractionFailure("no_readable_content", "The article body was empty");
  }
  if (!scopeDocumentToSingleArticle(document) && cleanup) scopeSummary(document, metadata);

  try {
    if (cleanup) prepareSectionHeadings(document);
    const introduction = cleanup ? headerIntroduction(document) : null;
    const readable = readArticle(document);
    return { metadata, readable, notes, introduction };
  } catch {
    throw new ExtractionFailure("readability_error", "Readability parse failed");
  }
}
