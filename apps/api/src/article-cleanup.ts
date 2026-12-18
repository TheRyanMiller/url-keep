import { parseHTML } from "linkedom";
import { isAccessLabel, removeLinkHint, tidyReaderMarkup } from "@url-keep/shared";
import { endsWithCutOffPrompt } from "./completeness";
import { imageDimension, prepareArticleImages } from "./article-images";

// Runs around Readability. Before it, on the whole page, while class names still say what
// a box is for: recover lazy and responsive photos and drop promotions and junk images.
// After it, on the article alone: drop leftover labels, inserts and repeated lines.
//
// Every rule must hold for any site. Use HTML structure, class names many sites share and
// published metadata. Never name a site, and keep phrase lists to generic interface words.
// When unsure, keep the text. Check a change with `npm run cleanup-report`.

// A box that holds this much of the page's prose may be the story, whatever its name.
const STORY_SHARE = 1 / 3;
// A sign-up box is a pitch and a button. Anything longer is judged block by block instead.
const PROMPT_BOX_WORDS = 80;
const TEXT_BLOCKS = "p, div, section, aside, header, footer, h1, h2, h3, h4, h5, h6, li, figcaption";
const STRUCTURE = "p, div, section, aside, h1, h2, h3, h4, h5, h6, ul, ol, li, figure, table, blockquote, pre";
const PROTECTED = "table, blockquote, pre, code, [data-keep-note], [data-keep-ref], [role=doc-footnote], [role=doc-endnotes], [data-footnotes], .footnotes, .endnotes";
const CONTENT = "img, figure, picture, sup, " + PROTECTED;

const JUNK_BOXES = [
  '[class*="newsletter" i]',
  '[id*="newsletter" i]',
  '[class*="signup" i]',
  '[id*="signup" i]',
  '[data-test*="newsletter" i]',
  '[data-testid*="newsletter" i]',
  '[class*="sign-up" i]',
  '[class*="related" i]',
  '[id*="related" i]',
  '[data-area*="related" i]',
  '[data-component*="related" i]',
  '[data-testid*="related" i]',
  '[class*="recirc" i]',
  '[class*="recommend" i]',
  '[class*="more-stories" i]',
  '[class*="latest-content" i]',
  '[class*="popularList" i]',
  '[class*="newestList" i]',
  '[class*="teaser-collection" i]',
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

// Whole blocks that are only an interface word: ad markers and article tools.
const LABELS =
  /^(?:advertisement|ad|ads|sponsored(?: content)?|paid (?:post|content|partner content)|partner content|skip (?:advertisement|ad)|share(?: this)?(?: article| story)?|share on \w+|copy link|link copied|gift(?: this)? (?:article|story)|save(?: article| story)?|print|comments?|listen(?: to)?(?: this)?(?: article| story)?(?: \d+ min(?:utes?)?)?|\d+ min(?:ute)? (?:read|listen))$/i;
// Sign-up boxes open with the call to action; prose that mentions a newsletter does not.
const NEWSLETTER =
  /^(?:sign up|subscribe|get|join|want|love|enjoy|like)\b.{0,100}\bnewsletters?\b|^(?:thanks|thank you) for (?:reading|signing up|subscribing)\b.{0,100}\bsubscri|^enter your email\b/i;
const DELIVERY_PROMPT =
  /(?:^|[.!?] )(?:sign up|get|receive|have)\b[^.!?]{0,100}\b(?:sent|delivered) (?:straight )?to your inbox\b/i;
const PROMPT_START =
  /^(?:subscribe|sign in|sign up|log in|register|create|already|to (?:continue|keep)|continue|keep reading|unlock|become|start|join|you(?:'ve| have))\b/i;
const PROMO =
  /^(?:related|read|read more|read next|see also|also read|more(?: (?:from|on) [^:|—–]{1,40})?|recommended(?: reading)?|most popular|trending|you (?:might|may) also like|keep reading|watch|listen|explore more)\s*[:|—–]/i;
const LIST_HEADING =
  /^(?:related(?: stories| articles| coverage)?|more(?: stories| from .{0,40}| on .{0,40})?|recommended(?: for you| reading)?|read (?:more|next)|most (?:popular|read)(?: in .{1,40})?|trending(?: now)?|you (?:might|may) also like|latest(?: news| stories)?|editors'? picks)\s*(?::|…|\.{3})?$/i;

function newsletterPrompt(text: string) {
  return NEWSLETTER.test(text) || DELIVERY_PROMPT.test(text);
}

// Account for the whole dateline. A date at the start of a correction or
// a sentence about the publication is still part of the article.
function isDateline(text: string) {
  if (!/^(?:published|updated|posted)\b/i.test(text) || !/\b(?:\d{4}|\d{1,2}:\d{2})\b/.test(text)) return false;
  const remainder = text
    .replace(/\b(?:published|updated|posted|original)(?: on)?\b/gi, "")
    .replace(/\b(?:mon|tue|wed|thu|fri|sat|sun)\b(?= \d{1,2}:)/gi, "")
    .replace(/\b(?:[a-z]{3,9}\.? \d{1,2}(?:,? \d{4})?|\d{1,2} [a-z]{3,9}\.? \d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/gi, "")
    .replace(/(?:at )?\b\d{1,2}:\d{2}(?: ?[ap]\.?m\.?)?(?: [A-Z]{2,5}\b)?/gi, "")
    .replace(/(?: by |\/ )\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){0,3}$/u, "");
  return !remainder.replace(/[\s,;:/|·–—-]/g, "");
}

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
    if (paragraph.closest("a")) return total;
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
  if (box.closest(PROTECTED + ", figure") || box.querySelector(PROTECTED + ", figure, sup")) return false;
  const text = textOf(box);
  if (!text) return !box.querySelector("img");
  const names = boxNames(box);
  const cards = [...box.querySelectorAll("li")];
  if (/(?:related|latest)[-_ ](?:articles|stories|posts|content)/i.test(names) &&
      cards.length >= 2 && isMostlyLinks(box) &&
      [...box.querySelectorAll("p")].every(p => p.closest("a")) &&
      cards.every(card => isMostlyLinks(card) && (card.querySelector("img") || isLinkOnly(card)))) return true;
  if (/(?:popular|newest)[-_ ]?list/i.test(names) && cards.length >= 3 && !box.querySelector("p") &&
      box.closest('aside, [role="complementary"], [class*="sidebar" i], [class$="_aside" i]') &&
      cards.every(card => isMostlyLinks(card) && card.querySelectorAll("a[href]").length === 1)) return true;
  if (/teaser-collection\b/i.test(names) && !box.querySelector("p")) {
    const panels = [...box.querySelectorAll('[class$="card" i]')];
    if (panels.length >= 3 && panels.every(card => card.querySelector("h2 a, h3 a, h4 a") &&
        card.querySelector("img, time") && textOf(card).length < 300)) {
      const rest = box.cloneNode(true) as Element;
      for (const node of rest.querySelectorAll('[class$="card" i], h2, h3, h4')) remove(node);
      if (!textOf(rest)) return true;
    }
  }
  // A carousel can have more than eighty words of linked headlines. Check
  // that every card is a link and the heading is the only other text.
  const heading = box.querySelector("h2, h3, h4");
  if (heading && LIST_HEADING.test(textOf(heading)) && box.querySelectorAll("a").length >= 3 &&
      !box.querySelector("p")) {
    const slides = [...box.querySelectorAll('.swiper-slide, [aria-roledescription="slide"]')];
    if (slides.length >= 3 && slides.every(slide => slide.querySelector("a[href]") && textOf(slide).length < 240)) {
      const copy = box.cloneNode(true) as Element;
      for (const slide of copy.querySelectorAll('.swiper-slide, [aria-roledescription="slide"]')) remove(slide);
      if (textOf(copy) === textOf(heading)) return true;
    }
    const copy = box.cloneNode(true) as Element;
    for (const link of copy.querySelectorAll("a")) remove(link);
    if (textOf(copy) === textOf(heading)) return true;
  }
  if (words(text) > PROMPT_BOX_WORDS) return false;
  // Localized forms can contain several hidden validation messages.
  // Require all of the field, submission and error states, and no prose.
  if (/newsletter/i.test(names) && text.length < 600 && !endsWithCutOffPrompt(text) &&
      box.querySelector('form input[type=email]') && box.querySelector('form button[type=submit]') &&
      box.querySelectorAll('form [class*="error" i], form [role=alert]').length >= 2 &&
      [...box.querySelectorAll("p")].every(p => textOf(p).length < 100)) return true;
  if (/newsletter|sign[-_]?up/i.test(names) && !endsWithCutOffPrompt(text) &&
      (box.querySelector('input[type="email"], fieldset label') || [...box.querySelectorAll("a, button")].some(
        control => /^(?:subscribe|sign up)$/i.test(textOf(control)))) &&
      /\b(?:email|inbox|delivered|newsletter)\b/i.test(text) &&
      [...box.querySelectorAll("p")].every(p => {
        const line = textOf(p);
        return isMostlyLinks(p) || newsletterPrompt(line) || /^(?:subscribe|sign up)$/i.test(line) ||
          (p.closest("footer") && p.querySelectorAll("a").length >= 2 && /privacy policy/i.test(line) && /\bterms\b/i.test(line));
      })) return true;
  // Account for the whole box. A single Share button or signup beside prose
  // is evidence about that control alone.
  const rest = box.cloneNode(true) as Element;
  if (isMostlyLinks(box)) {
    for (const link of rest.querySelectorAll("a")) remove(link);
    return !textOf(rest) || LIST_HEADING.test(textOf(rest));
  }
  if (LABELS.test(text)) return !box.querySelector("h1,h2,h3,h4,h5,h6,li");
  const prompts = [...rest.querySelectorAll("p")].filter((p) => newsletterPrompt(textOf(p)));
  if (!prompts.length) return false;
  for (const prompt of prompts) remove(prompt);
  for (const control of rest.querySelectorAll("h2,h3,h4,button")) remove(control);
  return !textOf(rest);
}

function boxNames(box: Element) {
  return [box.id, box.className, box.getAttribute("data-testid"), box.getAttribute("data-test"),
    box.getAttribute("aria-label"), box.getAttribute("data-area"), box.getAttribute("data-component")].join(" ");
}

// These signals disappear during Readability. Require a recognizable widget
// and matching contents. Leave nav sections, footers and asides alone by default.
function dropPageTools(document: Document, pageProse: number) {
  const tools = [
    'nav', '[role="navigation"]', '[itemtype$="/BreadcrumbList"]', '[class*="breadcrumb" i]', '[id*="breadcrumb" i]',
    '[class*="print" i]', '[class*="copyright" i]', '[class*="author" i]',
    '[class*="share-modal" i]', '[class*="share-dialog" i]', '[class*="story-tools" i]',
    'article p[class*="categories" i]', 'article p[class*="post-tags" i]',
    '[class*="rollover" i]', '[class*="hovercard" i]', '[class*="popover" i]', '[role=tooltip]',
  ].join(", ");
  for (const box of document.querySelectorAll(tools)) {
    if (!box.isConnected || box.closest(PROTECTED + ", figure, sup") ||
        box.querySelector(PROTECTED + ", figure, sup, h1, article, main")) continue;
    const names = boxNames(box);
    const text = textOf(box);
    // Readability can take the first short node named "author" as the
    // byline. A prose paragraph in a profile is not a person's name.
    if (/author/i.test(names) && text.length < 100 && box.querySelector("p") &&
        !box.querySelector("a, img") && /[.!?]\s+\p{Lu}/u.test(text)) {
      if (/author/i.test(box.className)) box.className = box.className.replace(/\S*author\S*/gi, "");
      continue;
    }
    if (!text || text.length > 1200) continue;
    const links = box.querySelectorAll("a[href]");
    if ((/bread[-_ ]?crumb/i.test(names) || box.matches('[itemtype$="/BreadcrumbList"]')) &&
        links.length && !box.querySelector("p") && (box.matches('nav, [role=navigation], [itemtype]') || isMostlyLinks(box))) {
      remove(box);
    } else if (/share[-_](?:modal|dialog)/i.test(names) && text.length < 220 && links.length >= 3 &&
        box.querySelector("input[readonly]") && box.querySelector("button") &&
        [...box.querySelectorAll("p")].every(p => textOf(p).length < 40)) {
      remove(box);
    } else if (/story[-_]tools/i.test(names) && links.length === 1 && /^\d[\d,]* comments?$/i.test(text)) {
      remove(box);
    } else if (box.matches("a[href]") && text.length < 32 && /print/i.test(names) && /button/i.test(names) &&
        box.querySelector("svg") && /(?:^|[/_-])print(?:[/_-]|$)/i.test(box.getAttribute("href")!)) {
      remove(box);
    } else if (box.matches("p") && links.length >= 3 && isMostlyLinks(box) &&
        /categories|post-tags/i.test(names) &&
        [...links].every(a => a.matches('a[rel~=category], a[rel~=tag]') || a.closest('[class*="post-category" i]'))) {
      const rest = box.cloneNode(true) as Element;
      for (const a of rest.querySelectorAll("a")) remove(a);
      if (!textOf(rest).replace(/[\s,·|]/g, "")) remove(box);
    } else if (holdsStory(box, pageProse)) continue;
    else if (/(?:^|[\s_-])print[-_](?:header|footer|tools)\b/i.test(names) &&
        (/^https?:\/\/\S+$/i.test(text) || /^©.{1,140}$/.test(text) ||
          (/reprints?/i.test(text) && /print (?:article|story)/i.test(text) && text.length < 80))) {
      remove(box);
    } else if (/copyright/i.test(names) && /©/.test(text) && /\b(?:tel|fax)\b/i.test(text) && /\d{3}[-. ]\d{4}/.test(text)) {
      remove(box);
    } else if (/(?:^|[\s_-])author[-_](?:(?:mini[-_])?bio(?:graphy)?|details|profile|box)(?:$|[\s_-])/i.test(names) &&
        box.querySelector('[itemprop=description], [itemprop=author], .bio, h2, h3, h4, h5, h6') &&
        (links.length || box.querySelector("img")) && box.querySelectorAll("p").length <= 3) {
      remove(box);
    } else if ((/rollover|hovercard|popover/i.test(names) || box.matches("[role=tooltip]")) &&
        box.previousElementSibling?.matches("a[href]") &&
        box.matches("span, [role=tooltip]") && links.length >= 3 &&
        !box.querySelector("p, li") && isMostlyLinks(box) && !box.querySelector('a[href^="#"]')) {
      // A name in mid-sentence can have a whole menu of other articles
      // attached to it. Keep the original link and all surrounding text.
      remove(box);
    }
  }
}

function preserveEditorialNotes(document: Document) {
  // Readability unconditionally discards footers. Move only an explicitly
  // labeled correction or editor's note, leaving any controls behind.
  const story = 'article, main, [role="main"], [itemprop~="articleBody"], .entry-content, .post-content, .article-body';
  for (const footer of document.querySelectorAll("footer")) {
    if (!footer.closest(story) || footer.closest(PROTECTED + ", aside, nav, [hidden], [aria-hidden=true]") || hiddenByLayout(footer)) continue;
    for (const p of footer.querySelectorAll("p")) {
      const group = p.parentElement;
      if (group !== footer && !(group?.parentElement === footer && group.matches("div, section") &&
          !group.matches("[hidden], [aria-hidden=true]") && !hiddenByLayout(group))) continue;
      if (isMostlyLinks(p) || p.querySelector("button, input")) continue;
      if (/^(?:(?:a )?corrections?(?:\s*[:—–]|\s+(?:was|to|issued)\b)|(?:editor|author)[’']s note\s*[:—–])/i.test(textOf(p)))
        footer.before(p);
    }
  }
}

function dropFollowControls(document: Document) {
  const author = document.querySelector('meta[name=author]')?.getAttribute("content")?.trim();
  for (const popover of document.querySelectorAll('aside[aria-hidden="true"], [role="dialog"][aria-hidden="true"]')) {
    const control = popover.previousElementSibling;
    const detail = popover.nextElementSibling;
    // A follow button with the exact author name can leave an orphaned
    // half-sentence when Readability pulls the name out as the byline.
    if (author && control?.matches('button, [role=button]') && textOf(control) === author &&
        detail?.matches("span") && !detail.querySelector(CONTENT + ", a") &&
        textOf(detail).length < 320 && /^(?:writes (?:about|for)|covers|is an? .{0,48}(?:editor|writer|reporter))\b/i.test(textOf(detail)) &&
        !detail.closest(PROTECTED)) detail.remove();

    const list = popover.closest("ul");
    const prompt = list?.previousElementSibling;
    if (list && prompt && !list.closest(PROTECTED) && !prompt.querySelector(CONTENT) &&
        /^follow (?:topics|authors)\b/i.test(textOf(prompt)) && textOf(prompt).length < 240 &&
        [...list.children].every(item => item.querySelector('aside[aria-hidden="true"], [role=dialog][aria-hidden=true]')) &&
        !list.querySelector(PROTECTED)) {
      list.remove();
      prompt.remove();
    }
  }
}

// A site menu can itself outscore a short report. Do this only after
// collecting notes, since the author may keep the note targets here.
export function removeNavigationFooters(document: Document) {
  // A short blog entry can lose to its sidebar. Only trust a paired
  // primary column and a small, separate tag cloud with explicit tag links.
  for (const primary of document.querySelectorAll("#primary, .primary, main")) {
    const side = primary.nextElementSibling;
    if (!side?.matches('#secondary, .secondary, [role="complementary"]') ||
        side.querySelector(CONTENT + ", article, main, h1") || textOf(side).length > 600 ||
        [...side.querySelectorAll("p")].some(p => textOf(p).length >= 150) ||
        side.querySelectorAll('a[rel~="tag"]').length < 2 ||
        ![...primary.querySelectorAll("p")].some(p => textOf(p).length >= 100 && !isMostlyLinks(p))) continue;
    remove(side);
    for (const panel of primary.querySelectorAll('[class*="recent" i]')) {
      if (!/recent[-_](?:articles|posts|stories)\b/i.test(panel.className) ||
          panel.querySelector(CONTENT + ", article, p, h1") || !isMostlyLinks(panel)) continue;
      const items = [...panel.querySelectorAll("li")];
      if (items.length >= 3 && items.every(item => item.querySelector("a[href]") && textOf(item).length < 240))
        remove(panel);
    }
  }
  for (const footer of document.querySelectorAll("article > footer")) {
    if (footer.querySelector(CONTENT) || footer.querySelectorAll("a").length < 5 ||
        !footer.querySelector("nav, form, " + JUNK_BOXES)) continue;
    const article = footer.parentElement!;
    if ([...article.querySelectorAll("p")].some(p => !footer.contains(p) && textOf(p).length >= 100)) remove(footer);
  }
  // Short articles often share their parent with longer job or news
  // listings. Require an explicit body boundary and repeated linked cards
  // outside it. Leave lists in the article (including job roundups) alone.
  const scanned = new Set<Element>();
  for (const body of document.querySelectorAll('article [itemprop~="articleBody"], article [class*="article-body" i]')) {
    const parent = body.parentElement;
    if (!parent || scanned.has(parent) ||
        (!body.matches('[itemprop~="articleBody"]') && !/(?:^|[\s_-])article-body(?:$|\s)/i.test(body.className)) ||
        !body.querySelector("p") || textOf(body).length < 250) continue;
    scanned.add(parent);
    for (let box = body.nextElementSibling; box; ) {
      const next = box.nextElementSibling;
      if (/(?:^|[\s_-])(?:jobs|careers|related|latest|recommended)(?:$|[\s_-])/i.test(boxNames(box)) &&
          !box.querySelector(PROTECTED + ", figure, sup, article, h1")) {
        const items = [...box.querySelectorAll("li")];
        if (items.length >= 3 && items.every(li => li.querySelector("h2 a, h3 a, h4 a, h5 a")) &&
            [...box.querySelectorAll("p")].every(p => p.closest("li"))) box.remove();
      }
      box = next;
    }
  }
}

// A cookie dialog or player notice can be longer than the report. Match
// both the controls and their subject. A privacy article is still prose.
function dropOverlays(document: Document) {
  const dialog = '[role="dialog"], [class*="cookie" i], [class*="consent" i], [class*="prompt" i], [class*="adblock" i]';
  for (const box of document.querySelectorAll(dialog)) {
    if (!box.isConnected || box.matches("body, main, article") || box.closest(PROTECTED) ||
        box.querySelector(PROTECTED + ", article, main, h1, figure, [itemprop=articleBody]")) continue;
    const text = textOf(box);
    if (text.length > 3500) continue;
    const controls = box.querySelectorAll("button, [role=button]");
    const cookies = /\bcookies?\b/i.test(text) && (controls.length >= 2 ||
      (/privacy/i.test(text) && box.querySelectorAll("a[href]").length >= 2 && /consent|prompt|dialog/i.test(boxNames(box))));
    const player = /adblock/i.test(boxNames(box)) && box.closest('[class*="player" i]') &&
      text.length < 400 && controls.length && !box.querySelector("a");
    if (cookies || player) remove(box);
  }
}

function separateTimes(document: Document) {
  const field = 'time, [itemprop="datePublished"], [itemprop="dateModified"]';
  for (const time of document.querySelectorAll(field)) {
    const parent = time.parentElement;
    if (!parent || time.closest(PROTECTED + ", figure, [hidden], [aria-hidden=true]") || textOf(parent).length > 160) continue;
    const previous = time.previousSibling;
    if (previous?.nodeType === 1 && (previous as Element).matches(field) &&
        /\d/.test(textOf(previous as Element)) && /\d/.test(textOf(time))) time.before(" · ");
    else if (/^(?:(?:last )?(?:updated|published|posted|modified)(?: on)?):?$/i.test(previous?.textContent ?? "") &&
        /^\S/.test(time.textContent ?? "")) time.before(" ");
    // Readability drops aria-hidden dots commonly used between title,
    // timestamp and update. Keep a text separator for the reader.
    for (const divider of [time.previousElementSibling, time.nextElementSibling]) {
      if (divider?.matches('[aria-hidden="true"]') && /^[•·|]$/.test(textOf(divider)) &&
          !divider.childElementCount && divider.previousSibling && divider.nextSibling) divider.replaceWith(" · ");
    }
  }
}

// A long story can be split into a row of nested layout boxes, one per
// paragraph. Score them as siblings so an intervening card doesn't strand
// paragraphs. Keep named anchors, hidden content and any other siblings.
function groupParagraphs(document: Document) {
  const groups = new Map<Element, [Element, Element][]>();
  for (const p of document.querySelectorAll("article div > p, main div > p")) {
    let shell: Element = p;
    let parent = p.parentElement;
    while (parent?.tagName === "DIV" && parent.childElementCount === 1 &&
        [...parent.attributes].every(attr => attr.name === "class" || /^data-(?!keep-|footnote|hidden)/.test(attr.name)) &&
        [...parent.childNodes].every(node => node === shell || !node.textContent?.trim()) &&
        !parent.matches(JUNK_BOXES)) {
      shell = parent;
      parent = shell.parentElement;
    }
    if (!parent || shell === p || p.closest(PROTECTED + ", aside, footer, header, figure, nav, li, form")) continue;
    const group = groups.get(parent) ?? [];
    group.push([shell, p]);
    groups.set(parent, group);
  }
  for (const group of groups.values()) {
    if (group.filter(([, p]) => textOf(p).length >= 100 && !isMostlyLinks(p)).length < 3) continue;
    for (const [shell, p] of group) shell.replaceWith(p);
  }
}

export function hiddenByLayout(element: Element) {
  const { display, visibility } = (element as HTMLElement).style;
  return element.hasAttribute("hidden") || display === "none" || visibility === "hidden";
}

// Mark the pair, but don't group it until Readability has scored the
// paragraphs. Making a figure early can cost the story its lead photo.
function markPhotoCaptions(document: Document) {
  for (const marked of document.querySelectorAll("[data-keep-caption]")) marked.removeAttribute("data-keep-caption");
  for (const label of document.querySelectorAll('[class$="caption" i], [itemprop="caption"]')) {
    const photo = label.previousElementSibling;
    if (!photo || !label.parentElement?.matches("div, section, article, main") ||
        label.closest(PROTECTED + ", figure, aside, nav, a, li, [hidden], [aria-hidden=true]") ||
        !label.matches("p, div, span") || hiddenByLayout(label) || !textOf(label) || label.querySelector(CONTENT) ||
        !photo.matches("img, a, picture, div") || textOf(photo) || hiddenByLayout(photo) ||
        (!photo.matches("img") && photo.querySelectorAll("img").length !== 1)) continue;
    // Never move text or change the order of an unwrapped passage.
    let previous = label.previousSibling;
    while (previous && previous !== photo && !previous.textContent?.trim()) previous = previous.previousSibling;
    if (previous !== photo) continue;
    const anchor = label.firstElementChild;
    const target = photo.previousElementSibling;
    if (target?.matches("a[name], [id]") && anchor?.matches("a") && textOf(anchor) === "#" &&
        anchor.getAttribute("href") === "#" + (target.id || target.getAttribute("name"))) anchor.remove();
    // Readability replaces unstructured divs with new paragraphs,
    // dropping the attributes that identify a caption in the process.
    if (label.tagName === "DIV" && !label.querySelector(STRUCTURE)) {
      const span = document.createElement("span");
      while (label.firstChild) span.appendChild(label.firstChild);
      label.appendChild(span);
      span.setAttribute("data-keep-caption", "");
    } else {
      label.setAttribute("data-keep-caption", "");
    }
  }
}

function groupPhotoCaptions(root: Element) {
  for (const marker of root.querySelectorAll("[data-keep-caption]")) {
    marker.removeAttribute("data-keep-caption");
    const label = marker.parentElement?.matches("p, div") && marker.parentElement.childNodes.length === 1
      ? marker.parentElement : marker;
    const photo = label.previousElementSibling;
    if (!photo || label.parentElement?.closest("figure, p, a") ||
        textOf(photo) || (!photo.matches("img") && photo.querySelectorAll("img").length !== 1)) continue;
    const figure = root.ownerDocument.createElement("figure");
    const caption = root.ownerDocument.createElement("figcaption");
    photo.before(figure);
    figure.append(photo, caption);
    caption.append(label);
  }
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
    // Some layouts use separate crops for narrow and wide screens.
    // Require matching descriptions and mutually exclusive breakpoints.
    const images = figure.querySelectorAll("img");
    if (images.length === 2 && images[0].nextElementSibling === images[1] &&
        images[0].getAttribute("alt")?.trim() && images[0].getAttribute("alt") === images[1].getAttribute("alt")) {
      const [wide, narrow] = [...images].sort((a, b) => (imageDimension(b, "width") ?? 0) - (imageDimension(a, "width") ?? 0));
      if (wide.classList.contains("sm:hidden") && narrow.classList.contains("md:hidden") &&
          narrow.classList.contains("lg:hidden") && !hiddenByLayout(wide)) narrow.remove();
    }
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

// Restore boundaries normally supplied by CSS before the publisher's
// annotations disappear. Don't add spaces at arbitrary inline boundaries.
function prepareCaptions(document: Document) {
  for (const counter of document.querySelectorAll('[class*="gallery" i][class*="count" i], figcaption > .count')) {
    if (!counter.closest(PROTECTED) && !counter.querySelector(CONTENT + ", a") &&
        /^\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i.test(textOf(counter)) &&
        (!counter.closest("figcaption") || counter.nextElementSibling)) remove(counter);
  }
  for (const full of document.querySelectorAll(".caption-full, .caption-long")) {
    const shorter = full.nextElementSibling;
    if (!shorter?.matches(".caption-truncated, .caption-short") || full.closest(PROTECTED) ||
        shorter.querySelector(CONTENT + ", a") || hiddenByLayout(full)) continue;
    const shortText = textOf(shorter);
    if (textOf(full) === shortText || (/(?:…|\.{3})$/.test(shortText) &&
        textOf(full).startsWith(shortText.replace(/(?:…|\.{3})$/, "").trim()))) remove(shorter);
  }
  for (const caption of document.querySelectorAll('figcaption, .caption, [itemprop="caption"], [data-keep-caption]')) {
    if (caption.closest(PROTECTED)) continue;
    for (const toggle of caption.querySelectorAll(".hide-caption, .show-caption, .toggle-caption")) {
      if (/^(?:hide|show|toggle) caption$/i.test(textOf(toggle)) && !toggle.querySelector(CONTENT)) remove(toggle);
    }
    for (const credit of caption.querySelectorAll('[itemprop="creditText"], .credit, .photo-credit, .image-credit, [class$="__credit"]')) {
      const previous = credit.previousSibling?.textContent;
      if (previous && /\S$/.test(previous) && /^\S/.test(credit.textContent ?? "")) credit.before(" ");
      const other = caption.parentElement?.nextElementSibling;
      if (other?.matches(".credit") && !other.querySelector(CONTENT + ", a") && textOf(other) === textOf(credit)) remove(other);
    }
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
  // A script-rendered post may publish its complete no-JavaScript edition
  // inside the article body. Expose that fallback to Readability only when
  // the ordinary body has no paragraphs. Never run a script or template.
  for (const fallback of document.querySelectorAll('[itemprop~="articleBody"] > noscript, article > noscript')) {
    const parent = fallback.parentElement!;
    if (fallback.closest("aside, footer, nav, [hidden], [aria-hidden=true]") ||
        fallback.querySelector("form, script, input, iframe, template") ||
        fallback.querySelectorAll("p").length < 2 || textOf(fallback).length < 300 ||
        [...parent.querySelectorAll("p")].some(p => !p.closest("noscript") && textOf(p).length >= 60)) continue;
    while (fallback.firstChild) fallback.before(fallback.firstChild);
    fallback.remove();
  }
  for (const template of document.querySelectorAll("template")) remove(template);
  // A section folded away "until found" is still the page's text: the browser opens it for a
  // search or a tap, as phone layouts of long articles do. Readability drops whatever is hidden.
  for (const fold of document.querySelectorAll('[hidden="until-found" i]')) fold.removeAttribute("hidden");
  for (const link of document.querySelectorAll("a[href]")) removeLinkHint(link);
  dropResponsiveRepeats(document);
  dropPullQuotes(document);
  preserveEditorialNotes(document);
  dropFollowControls(document);
  dropOverlays(document);
  separateTimes(document);
  const pageProse = proseWords(document.body ?? document.documentElement);
  dropPageTools(document, pageProse);
  for (const box of [...document.querySelectorAll(JUNK_BOXES)]) {
    if (box.isConnected && !holdsStory(box, pageProse) && isPromotion(box)) remove(box);
  }
  prepareArticleImages(document);
  markPhotoCaptions(document);
  simplifyFigures(document);
  prepareCaptions(document);
  groupParagraphs(document);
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
  if (!text || /^H[1-6]$/.test(element.tagName) || element.querySelector(CONTENT)) return false;
  if (LABELS.test(text)) {
    const item = element.closest("li");
    if (!item) return isLeaf(element);
    const items = [...(item.parentElement?.children ?? [])];
    return items.every((item) => LABELS.test(textOf(item)));
  }
  if (!isLeaf(element)) return false;
  if (isAccessLabel(text)) return true;
  const count = words(text);
  if (count <= 40 && newsletterPrompt(text)) return true;
  // A prompt on its own. A paragraph of story that ends in one keeps its text.
  if (count <= 25 && PROMPT_START.test(text) && endsWithCutOffPrompt(text)) return true;
  return count <= 30 && isPromoLine(element, text);
}

function isLinkOnly(element: Element) {
  if (element.querySelector(CONTENT) || !element.querySelector("a[href]")) return false;
  const copy = element.cloneNode(true) as Element;
  for (const link of copy.querySelectorAll("a[href]")) remove(link);
  return !textOf(copy).replace(/[\s·•|–—-]/gu, "");
}

function removeRelatedItems(label: Element) {
  const first = label.nextElementSibling;
  if (!first) return;
  if (/^(?:UL|OL|DIV)$/.test(first.tagName) && isLinkOnly(first)) {
    remove(first);
    remove(label);
  } else if (first.tagName === "P" && isLinkOnly(first)) {
    const links = [first];
    let next = first.nextElementSibling;
    while (next?.tagName === "P" && isLinkOnly(next)) {
      links.push(next);
      next = next.nextElementSibling;
    }
    if (links.length >= 2 && !next) {
      for (const link of links) remove(link);
      remove(label);
    }
  }
}

export function cleanArticleHtml(html: string, known: { title: string | null; author: string | null }) {
  const { document } = parseHTML("<html><body></body></html>");
  const root = document.createElement("div");
  root.innerHTML = html;
  groupPhotoCaptions(root);
  tidyReaderMarkup(root, known.author);

  for (const block of [...root.querySelectorAll(TEXT_BLOCKS)]) {
    if (!root.contains(block) || block.closest(PROTECTED + ", figure, figcaption")) continue;
    const text = textOf(block);
    if (isJunkBlock(block, text)) {
      remove(block);
      continue;
    }
    if (/^(?:H[2-6]|P)$/.test(block.tagName) && LIST_HEADING.test(text) && !block.querySelector(CONTENT))
      removeRelatedItems(block);
  }

  // The reader shows the headline, byline and date itself.
  for (const block of [...root.querySelectorAll(TEXT_BLOCKS)].filter(isLeaf).slice(0, 4)) {
    if (block.closest(PROTECTED + ", figure, figcaption, li") || block.querySelector(CONTENT)) continue;
    const text = textOf(block);
    if (words(text) > 25) break;
    const headline = /^H[1-3]$/.test(block.tagName) && known.title && same(text, known.title);
    // A heading that starts with "By" is a section title, not a byline.
    const byline =
      words(text) <= 15 &&
      !/^H[1-6]$/.test(block.tagName) &&
      (isByline(text) || (known.author && (same(text, known.author) || /^by$/i.test(text))) || isDateline(text));
    if (headline || byline) remove(block);
    else if (words(text) >= 8) break;
  }

  // A repeated image can illustrate a different point. Only collapse
  // adjacent copies of the same markup, including the caption and links.
  for (const item of root.querySelectorAll("figure, figcaption, img")) {
    if (item.closest(PROTECTED)) continue;
    let next = item.nextSibling;
    while (next?.nodeType === 3 && !next.textContent?.trim()) next = next.nextSibling;
    if (next?.nodeType === 1 && next.nodeName === item.nodeName && (next as Element).outerHTML === item.outerHTML)
      remove(item);
  }

  for (const block of [...root.querySelectorAll("p, div, section, aside, figure, li, ul, ol")].reverse()) {
    if (!textOf(block) && !block.querySelector("img, table, hr, br")) remove(block);
  }
  return root.innerHTML;
}
