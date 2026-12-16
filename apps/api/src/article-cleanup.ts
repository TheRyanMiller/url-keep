import { parseHTML } from "linkedom";
import { isAccessLabel, removeLinkHint } from "@url-keep/shared";
import { endsWithCutOffPrompt } from "./completeness";

// Runs around Readability. Before it, on the whole page, while class names still say what
// a box is for: recover lazy and responsive photos and drop promotions and junk images.
// After it, on the article alone: drop leftover labels, inserts and repeated lines.
//
// Every rule must hold for any site. Use HTML structure, class names many sites share and
// published metadata. Never name a site, and keep phrase lists to generic interface words.
// When unsure, keep the text. Check a change with `npm run cleanup-report`.

const MAX_IMAGE_WIDTH = 1600;
// A box that holds this much of the page's prose may be the story, whatever its name.
const STORY_SHARE = 1 / 3;
// A sign-up box is a pitch and a button. Anything longer is judged block by block instead.
const PROMPT_BOX_WORDS = 80;
const TEXT_BLOCKS = "p, div, section, aside, header, footer, h1, h2, h3, h4, h5, h6, li, figcaption";
const STRUCTURE = "p, div, section, aside, h1, h2, h3, h4, h5, h6, ul, ol, li, figure, table, blockquote, pre";
const PROTECTED = "table, blockquote, pre, code";

const JUNK_BOXES = [
  '[class*="newsletter" i]',
  '[id*="newsletter" i]',
  '[class*="signup" i]',
  '[class*="sign-up" i]',
  '[class*="related" i]',
  '[id*="related" i]',
  '[class*="recirc" i]',
  '[class*="recommend" i]',
  '[class*="more-stories" i]',
  '[class*="most-popular" i]',
  '[class*="trending" i]',
  '[class*="outbrain" i]',
  '[class*="taboola" i]',
  '[class*="advert" i]',
  '[id*="advert" i]',
  '[class*="sponsor" i]',
  '[class~="ad" i]',
  '[class*="ad-slot" i]',
  '[class*="ad-container" i]',
  '[class*="ad-wrapper" i]',
  '[class*="adslot" i]',
  '[id^="ad-" i]',
  '[id^="google_ads" i]',
  "[data-ad]",
  "[data-ad-slot]",
  '[class*="social-share" i]',
  '[class*="share-tools" i]',
  '[class*="share-bar" i]',
  '[aria-label*="advertisement" i]',
].join(", ");

const PLACEHOLDER_SOURCE =
  /^data:|placeholder|blank\.(?:gif|png)|spacer\.|transparent\.(?:gif|png)|\/1x1[./]|lazy[-_]?load/i;
const LAZY_SOURCES = [
  "data-src",
  "data-lazy-src",
  "data-original",
  "data-hi-res-src",
  "data-full-src",
  "data-url",
];
const JUNK_IMAGE_NAME =
  /avatar|gravatar|author[-_]?(?:image|photo|pic|headshot)|byline|logo|sprite|(?:^|[\s_-])icon(?:$|[\s_-])|emoji|badge|profile[-_]?(?:pic|photo|image)/i;
const JUNK_IMAGE_URL =
  /\/(?:pixel|tracking|beacon|spacer)(?:[./?_-]|$)|\/1x1[./]|gravatar\.com|\/avatars?\/|\/logos?\/|sprite|\/emoji\//i;

// Whole blocks that are only an interface word: ad markers and article tools.
const LABELS =
  /^(?:advertisement|ad|ads|sponsored(?: content)?|paid (?:post|content|partner content)|partner content|skip (?:advertisement|ad)|share(?: this)?(?: article| story)?|share on \w+|copy link|link copied|gift(?: this)? (?:article|story)|save(?: article| story)?|print|comments?|listen(?: to)?(?: this)?(?: article| story)?(?: \d+ min(?:utes?)?)?|\d+ min(?:ute)? (?:read|listen))$/i;
// Sign-up boxes open with the call to action; prose that mentions a newsletter does not.
const NEWSLETTER =
  /^(?:sign up|subscribe|get|join|want|love|enjoy|like)\b.{0,100}\bnewsletters?\b|^(?:thanks|thank you) for (?:reading|signing up|subscribing)\b.{0,100}\bsubscri|\benter your email\b|\bdelivered (?:straight )?to your inbox\b/i;
const PROMPT_START =
  /^(?:subscribe|sign in|sign up|log in|register|create|already|to (?:continue|keep)|continue|keep reading|unlock|become|start|join|you(?:'ve| have))\b/i;
const PROMO =
  /^(?:related|read|read more|read next|see also|also read|more(?: (?:from|on) [^:|—–]{1,40})?|recommended(?: reading)?|most popular|trending|you (?:might|may) also like|keep reading|watch|listen|explore more)\s*[:|—–]/i;
const LIST_HEADING =
  /^(?:related(?: stories| articles| coverage)?|more(?: stories| from .{0,40}| on .{0,40})?|recommended(?: for you| reading)?|read (?:more|next)|most (?:popular|read)|trending(?: now)?|you (?:might|may) also like|latest(?: news| stories)?|editors'? picks)\s*:?$/i;
// "Updated Dec. 7, 2026", but not "Updated rates take effect Monday."
const DATELINE =
  /^(?:published|updated|posted)(?: on)?:?\s+(?:[a-z]{3,9}\.? \d{1,2}\b|\d{1,2} [a-z]{3,9}\b|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})/i;

function textOf(element: Element) {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function words(text: string) {
  return text ? text.split(" ").length : 0;
}

function same(a: string, b: string) {
  const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain(a) === plain(b);
}

// "By Ana Ruiz and Lee Park", but not "By noon, the line stretched around the block."
function isByline(text: string) {
  const names = /^by\s+(.+)$/i.exec(text)?.[1];
  return !!names && names.split(/[\s,]+/).every((word) => /^(?:and|&|\|)$/i.test(word) || /^\p{Lu}/u.test(word));
}

function remove(element: Element) {
  element.parentNode?.removeChild(element);
}

// Words of running text in paragraphs. Link text doesn't count: a list of headlines isn't prose.
function proseWords(element: Element) {
  const paragraphs = element.tagName === "P" ? [element] : [...element.querySelectorAll("p")];
  return paragraphs.reduce((total, paragraph) => {
    const linked = [...paragraph.querySelectorAll("a")].reduce((sum, link) => sum + words(textOf(link)), 0);
    return total + Math.max(0, words(textOf(paragraph)) - linked);
  }, 0);
}

// A mislabeled box can wrap the story itself, on a long page or a short one. Never drop one
// that holds the page's main structure or a large share of its prose.
function holdsStory(element: Element, pageProse: number) {
  if (["HTML", "BODY", "MAIN", "ARTICLE"].includes(element.tagName)) return true;
  if (element.querySelector("h1, article, main")) return true;
  return proseWords(element) >= pageProse * STORY_SHARE;
}

// A name proves nothing: "related-work" is a chapter and "ad-hoc" is a word. A box goes only
// when what it holds agrees: nothing to read, a list of links, or a sign-up prompt.
function isPromotion(box: Element) {
  if (/^H[1-6]$/.test(box.tagName)) return false;
  // Tables, quotes and code are content.
  if (box.matches(PROTECTED) || box.querySelector(PROTECTED)) return false;
  const text = textOf(box);
  if (!text) return !box.querySelector("img");
  if (words(text) > PROMPT_BOX_WORDS) return false;
  // Account for the whole box. A single Share button or signup beside prose
  // is evidence about that control alone.
  const rest = box.cloneNode(true) as Element;
  if (isMostlyLinks(box)) {
    for (const link of rest.querySelectorAll("a")) remove(link);
    return !textOf(rest) || LIST_HEADING.test(textOf(rest));
  }
  if (LABELS.test(text)) return !box.querySelector("h1,h2,h3,h4,h5,h6,li");
  const prompts = [...rest.querySelectorAll("p")].filter((p) => NEWSLETTER.test(textOf(p)));
  if (!prompts.length) return false;
  for (const prompt of prompts) remove(prompt);
  for (const control of rest.querySelectorAll("h2,h3,h4,button")) remove(control);
  return !textOf(rest);
}

function bestFromSrcset(value: string | null): string | null {
  if (!value) return null;
  const candidates = value
    .split(/,\s+/)
    .map((part) => {
      const [url, descriptor = "1x"] = part.trim().split(/\s+/);
      const size = Number.parseFloat(descriptor);
      return {
        url,
        width: descriptor.endsWith("w") ? size : null,
        density: descriptor.endsWith("x") ? size : null,
      };
    })
    .filter((candidate) => candidate.url && !PLACEHOLDER_SOURCE.test(candidate.url));
  if (!candidates.length) return null;
  const sized = candidates.filter((candidate) => candidate.width);
  if (sized.length) {
    const fitting = sized.filter((candidate) => candidate.width! <= MAX_IMAGE_WIDTH);
    const pool = fitting.length ? fitting : sized;
    return pool.reduce((best, candidate) =>
      (fitting.length ? candidate.width! > best.width! : candidate.width! < best.width!)
        ? candidate
        : best,
    ).url;
  }
  const dense = candidates.filter((candidate) => (candidate.density ?? 1) <= 2);
  return (dense.length ? dense : candidates).reduce((best, candidate) =>
    (candidate.density ?? 1) > (best.density ?? 1) ? candidate : best,
  ).url;
}

function imageSource(image: Element): { src: string; source?: Element } | null {
  const own =
    bestFromSrcset(image.getAttribute("srcset")) ??
    bestFromSrcset(image.getAttribute("data-srcset")) ??
    bestFromSrcset(image.getAttribute("data-lazy-srcset"));
  if (own) return { src: own };
  const picture = image.parentElement?.tagName === "PICTURE" ? image.parentElement : null;
  for (const source of picture?.querySelectorAll("source") ?? []) {
    const type = source.getAttribute("type");
    if (type && !/^image\/(?:jpeg|jpg|png|webp|avif|gif)$/i.test(type)) continue;
    if (isTinyImage(source)) continue;
    const url =
      bestFromSrcset(source.getAttribute("srcset")) ??
      bestFromSrcset(source.getAttribute("data-srcset"));
    if (url) return { src: url, source };
  }
  for (const name of LAZY_SOURCES) {
    const url = image.getAttribute(name)?.trim();
    if (url && !PLACEHOLDER_SOURCE.test(url)) return { src: url };
  }
  const src = image.getAttribute("src")?.trim();
  return src && !PLACEHOLDER_SOURCE.test(src) ? { src } : null;
}

function dimension(image: Element, name: "width" | "height") {
  const value = image.getAttribute(name);
  return value && /^\d{1,5}$/.test(value.trim()) ? Number(value) : null;
}

function isTinyImage(image: Element) {
  const width = dimension(image, "width");
  const height = dimension(image, "height");
  if ((width !== null && width <= 2) || (height !== null && height <= 2)) return true;
  return width !== null && height !== null && width < 64 && height < 64;
}

function isJunkImage(image: Element, src: string) {
  if (isTinyImage(image)) return true;
  const names = [image, image.parentElement, image.parentElement?.parentElement]
    .map((element) => `${element?.getAttribute("class") ?? ""} ${element?.getAttribute("id") ?? ""}`)
    .join(" ");
  return JUNK_IMAGE_NAME.test(names) || JUNK_IMAGE_URL.test(src);
}

function hiddenByLayout(element: Element) {
  const { display, visibility } = (element as HTMLElement).style;
  return element.hasAttribute("hidden") || display === "none" || visibility === "hidden";
}

// Readability penalizes containers named "media", even inside a figure. Collapse
// only shells around a single photo. An aria-hidden wrapper can still be visible
// when the caption describes the photo. Leave links and hidden variants intact.
function simplifyFigures(document: Document) {
  for (const image of document.querySelectorAll("figure img")) {
    let box = image.parentElement;
    while (box?.matches("picture, div, span") && box.childElementCount === 1 && !textOf(box)) {
      if (hiddenByLayout(box) || box.matches(JUNK_BOXES)) break;
      box.replaceWith(image);
      box = image.parentElement;
    }
  }

  for (const figure of document.querySelectorAll("figure")) {
    if (!figure.querySelector("img") || figure.querySelector("figure, figcaption")) continue;
    const paragraphs = figure.querySelectorAll("p");
    if (paragraphs.length !== 1) continue;
    const line = paragraphs[0];
    const marker = '[class*="caption" i], [itemprop="caption"]';
    if (line.querySelector("img") || !(line.matches(marker) || line.querySelector(marker))) continue;
    const caption = document.createElement("figcaption");
    line.replaceWith(caption);
    caption.appendChild(line);
  }
}

// Some responsive layouts render two copies of the same passage side by side
// in the DOM. Require both layout labels and identical prose. Leave ordinary
// repetitions and variants with their own links or media alone.
function dropResponsiveRepeats(document: Document) {
  const variant = (element: Element) =>
    /(?:^|[\s_-])(mobile|desktop)(?:$|[\s_-])/i.exec(element.className)?.[1].toLowerCase();
  const distinct = "a, img, picture, svg, video, audio, iframe, canvas, pre, code, table";
  const variants = '[class*="mobile" i], [class*="desktop" i]';
  for (const first of document.querySelectorAll(variants)) {
    const second = first.nextElementSibling;
    if (!second || first.tagName !== second.tagName || first.matches(distinct)) continue;
    const a = variant(first);
    const b = variant(second);
    if (!a || !b || a === b || !first.querySelector("p") || !second.querySelector("p")) continue;
    if (first.querySelector(distinct) || second.querySelector(distinct)) continue;
    const text = textOf(first);
    if (text && text === textOf(second)) {
      remove(hiddenByLayout(first) || first.getAttribute("aria-hidden") === "true" ? first : second);
    }
  }
}

// A pull quote can repeat a sentence from a nearby paragraph. Require a
// presentation hint and the exact passage, and keep attributed or linked quotes.
function dropPullQuotes(document: Document) {
  for (const quote of document.querySelectorAll("blockquote")) {
    if (!/(?:^|[ _-])(?:pull[-_]?quote|featured)(?:$|[ _-])/i.test(quote.className) ||
        quote.hasAttribute("cite") || quote.querySelector("a, cite, footer, img, sup, pre, code")) continue;
    const text = textOf(quote);
    if (text.length < 80) continue;
    let previous = quote.previousElementSibling;
    for (let i = 0; i < 3 && previous?.tagName === "P"; i++, previous = previous.previousElementSibling) {
      if (textOf(previous).includes(text)) {
        remove(quote);
        break;
      }
    }
  }
}

export function preparePage(document: Document) {
  // A section folded away "until found" is still the page's text: the browser opens it for a
  // search or a tap, as phone layouts of long articles do. Readability drops whatever is hidden.
  for (const fold of document.querySelectorAll('[hidden="until-found" i]')) fold.removeAttribute("hidden");
  for (const link of document.querySelectorAll("a[href]")) removeLinkHint(link);
  dropResponsiveRepeats(document);
  dropPullQuotes(document);
  const pageProse = proseWords(document.body ?? document.documentElement);
  for (const box of [...document.querySelectorAll(JUNK_BOXES)]) {
    if (box.isConnected && !holdsStory(box, pageProse) && isPromotion(box)) remove(box);
  }
  for (const image of [...document.querySelectorAll("img")]) {
    const selected = imageSource(image);
    if (!selected || isJunkImage(image, selected.src)) {
      remove(image);
      continue;
    }
    image.setAttribute("src", selected.src);
    // The selected crop can have a different aspect ratio from the fallback.
    if (selected.source) {
      const width = dimension(selected.source, "width");
      const height = dimension(selected.source, "height");
      if (width && height) {
        image.setAttribute("width", String(width));
        image.setAttribute("height", String(height));
      }
    }
    for (const name of ["srcset", "data-srcset", "data-lazy-srcset", "sizes", "loading"]) {
      image.removeAttribute(name);
    }
  }
  for (const source of [...document.querySelectorAll("picture source")]) remove(source);
  simplifyFigures(document);
}

function isLeaf(element: Element) {
  return !element.querySelector(STRUCTURE);
}

function isMostlyLinks(element: Element) {
  const text = textOf(element);
  const linked = [...element.querySelectorAll("a")].map(textOf).join(" ");
  return text.length > 0 && linked.length >= text.length * 0.5;
}

// A promotion is a label and then a link to another story.
function isPromoLine(element: Element, text: string) {
  const label = PROMO.exec(text);
  if (!label) return false;
  const rest = text.slice(label[0].length).trim();
  const linked = [...element.querySelectorAll("a")].map(textOf).join(" ");
  return linked.length > 0 && linked.length >= rest.length * 0.5;
}

function isJunkBlock(element: Element, text: string) {
  if (!text || /^H[1-6]$/.test(element.tagName)) return false;
  if (LABELS.test(text)) {
    const item = element.closest("li");
    if (!item) return isLeaf(element);
    const items = [...(item.parentElement?.children ?? [])];
    return items.every((item) => LABELS.test(textOf(item)));
  }
  if (!isLeaf(element)) return false;
  if (isAccessLabel(text)) return true;
  const count = words(text);
  if (count <= 40 && NEWSLETTER.test(text)) return true;
  // A prompt on its own. A paragraph of story that ends in one keeps its text.
  if (count <= 25 && PROMPT_START.test(text) && endsWithCutOffPrompt(text)) return true;
  return count <= 30 && isPromoLine(element, text);
}

export function cleanArticleHtml(html: string, known: { title: string | null; author: string | null }) {
  const { document } = parseHTML("<html><body></body></html>");
  const root = document.createElement("div");
  root.innerHTML = html;

  for (const block of [...root.querySelectorAll(TEXT_BLOCKS)]) {
    if (!root.contains(block) || block.closest(PROTECTED)) continue;
    const text = textOf(block);
    if (isJunkBlock(block, text)) {
      remove(block);
      continue;
    }
    if (/^H[2-6]$|^P$/.test(block.tagName) && LIST_HEADING.test(text)) {
      const list = block.nextElementSibling;
      if (list && /^(?:UL|OL|DIV)$/.test(list.tagName) && isMostlyLinks(list)) {
        remove(list);
        remove(block);
      }
    }
  }

  // The reader shows the headline, byline and date itself.
  for (const block of [...root.querySelectorAll(TEXT_BLOCKS)].filter(isLeaf).slice(0, 4)) {
    const text = textOf(block);
    if (words(text) > 25) break;
    const headline = /^H[1-3]$/.test(block.tagName) && known.title && same(text, known.title);
    // A heading that starts with "By" is a section title, not a byline.
    const byline =
      words(text) <= 15 &&
      !/^H[1-6]$/.test(block.tagName) &&
      (isByline(text) || (known.author && same(text, known.author)) || DATELINE.test(text));
    if (headline || byline) remove(block);
  }

  // Compare innermost blocks only: a caption's own paragraph is not a repeat of the caption.
  // Page markup repeats a caption. A line that repeats in the text itself is a refrain.
  let previous: Element | null = null;
  for (const block of [...root.querySelectorAll("p, figcaption")].filter((block) => !block.querySelector("p, figcaption"))) {
    const text = textOf(block);
    const caption = block.closest("figcaption") ?? previous?.closest("figcaption");
    if (previous && caption && words(text) >= 4 && same(text, textOf(previous))) remove(block);
    else if (text) previous = block;
  }

  const seen = new Set<string>();
  for (const image of [...root.querySelectorAll("img")]) {
    const src = image.getAttribute("src");
    if (!src) continue;
    if (seen.has(src)) remove(image);
    seen.add(src);
  }

  for (const block of [...root.querySelectorAll("p, div, section, aside, figure, li, ul, ol")].reverse()) {
    if (!textOf(block) && !block.querySelector("img, table, hr, br")) remove(block);
  }
  return root.innerHTML;
}
