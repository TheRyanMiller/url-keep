import { parseHTML } from "linkedom";
import { forEachFootnote } from "@url-keep/shared";

const NOTE_ID = /^(?:user-content-)?(?:fn|footnote|note|cite_note)(?:[-_:]|\d)/i;
const ENDNOTES = '[data-footnotes], .footnotes, .endnotes, [role="doc-endnotes"]';
const BACKLINK = '[data-footnote-backref], [role="doc-backlink"], .footnote-backref, .footnote-back';

// Only recover a text aside linked from the prose in its own article. Don't
// promote controls, navigation or a list of links to supplementary reading.
function isSupplement(ref: Element, aside: Element) {
  const article = ref.closest("article");
  if (!article || article !== aside.closest("article") || !ref.closest("p, li") ||
      ref.closest("aside, nav, header, footer, sup") || ref.querySelector("img, sup") ||
      aside.closest("nav, footer, [hidden], [aria-hidden=true], [data-keep-controls]") ||
      aside.querySelector("main, article, h1, form, input, textarea, button, select, nav, [role=button], aside, iframe, script, video, img")) return false;
  const text = aside.textContent?.trim() ?? "";
  const links = [...aside.querySelectorAll("a")].reduce((n, a) => n + (a.textContent?.length ?? 0), 0);
  return !!aside.querySelector("p") && text.length > links * 2;
}

// Capture the relationships before Readability removes IDs, classes and asides.
export function collectFootnotes(document: Document, base: URL) {
  const notes = new Map<string, { target: string; body: string; citations?: string[] }>();
  const supplements = new Map<Element, string>();
  const removed = new Set<Element>();
  const sections = new Set<Element>();
  for (const el of document.querySelectorAll("[data-keep-ref], [data-keep-note]")) {
    el.removeAttribute("data-keep-ref");
    el.removeAttribute("data-keep-note");
  }
  const ids = new Map<string, Element | null>();
  for (const el of document.querySelectorAll("[id]")) ids.set(el.id, ids.has(el.id) ? null : el);
  for (const ref of document.querySelectorAll("a[href*='#']")) {
    if (ref.closest("pre, code, " + ENDNOTES)) continue;
    const label = ref.textContent?.trim() ?? "";
    const number = label.startsWith("[") && label.endsWith("]") ? label.slice(1, -1) : label;
    if (!label || ref.querySelector("img")) continue;
    let id: string;
    try {
      const url = new URL(ref.getAttribute("href")!, base);
      if (url.origin !== base.origin || url.pathname !== base.pathname || url.search !== base.search) continue;
      id = decodeURIComponent(url.hash.slice(1));
    } catch { continue; }
    if (!id) continue;
    const sup = ref.parentElement?.closest("sup");
    const explicit = ref.matches('[data-footnote-ref], [role="doc-noteref"], .footnote-ref, .footnote-reference');
    const target = ids.get(id);
    if (!/^[1-9]\d{0,4}$/.test(number)) {
      if (target?.tagName === "ASIDE" && !explicit && !target.closest(ENDNOTES) && isSupplement(ref, target)) {
        const key = supplements.get(target) ?? "s" + (supplements.size + 1);
        supplements.set(target, key);
        ref.setAttribute("data-keep-ref", key);
      }
      continue;
    }
    const section = target?.closest(ENDNOTES);
    const numbered = sup || ref.querySelector("sup");
    if (!explicit && !(numbered && (NOTE_ID.test(id) || section || target?.matches('[role="doc-footnote"]')))) continue;
    const popup = sup?.querySelector(":scope > .footnote-pop, :scope > .footnote-popup, :scope > [role=tooltip]");
    // A tooltip may be a shortened copy of a full, numbered endnote.
    const source = section && target?.matches("li") ? target : popup ?? target;
    if (!source || source.contains(ref) || ref.contains(source) || !source.textContent?.trim()) continue;
    if (!popup && !source.matches("li, aside, p, div, [role=doc-footnote]")) continue;
    const copy = source.cloneNode(true) as Element;
    for (const link of copy.querySelectorAll("a")) {
      if (link.matches(BACKLINK) || (/^[↩↵↑⤴\uFE0E\uFE0F]+$/u.test(link.textContent?.trim() ?? "") &&
          link.getAttribute("href")?.startsWith("#"))) link.remove();
    }
    if (!copy.textContent?.trim()) continue;
    const body = copy.tagName === "P" ? copy.outerHTML : copy.innerHTML.trim();
    const previous = notes.get(number);
    if (previous && (previous.target !== id || previous.body !== body)) continue;
    notes.set(number, { target: id, body });
    ref.setAttribute("data-keep-ref", number);
    if (!sup) {
      const wrapper = document.createElement("sup");
      ref.textContent = number;
      ref.replaceWith(wrapper);
      wrapper.append(ref);
    }
    removed.add(source);
    if (popup) removed.add(popup);
    if (section && source === target) sections.add(section);
  }
  for (const source of removed) source.remove();
  for (const section of sections) {
    if (!section.querySelector("li, p, img, table") &&
        /^(?:footnotes|endnotes|notes)?$/i.test(section.textContent?.trim() ?? "")) section.remove();
  }
  // Capture after removing popup copies. Keep the original link as a fallback.
  for (const [aside, key] of supplements) {
    const citations = [...aside.querySelectorAll("sup > a[data-keep-ref]")].map(a => a.getAttribute("data-keep-ref")!);
    notes.set(key, { target: aside.id, body: aside.innerHTML, citations });
    // Readability can promote a long aside into the body before dropping asides.
    aside.remove();
  }
  return notes;
}

export function appendFootnotes(html: string, notes: ReturnType<typeof collectFootnotes>, preview: boolean) {
  if (!notes.size) return html;
  const { document } = parseHTML("<html><body></body></html>");
  document.body.innerHTML = html;
  const used = new Set([...document.querySelectorAll("a[data-keep-ref]")].map(a => a.getAttribute("data-keep-ref")));
  for (const key of used) {
    if (!key?.startsWith("s")) continue;
    if (preview) used.delete(key);
    else for (const citation of notes.get(key)?.citations ?? []) used.add(citation);
  }
  return html + Array.from(notes, ([number, note]) =>
    used.has(number) ? `<div data-keep-note="${number}">${note.body}</div>` : "").join("");
}

// The archive retains every citation. Only the spoken and timed versions omit them.
export function removeFootnotes(root: Element) {
  forEachFootnote(root, (ref, note, id) => {
    note.remove();
    if (!id.startsWith("s")) ref.remove();
  });
}

const BREAK = /^(?:P|DIV|SECTION|HEADER|FOOTER|ARTICLE|H[1-6]|LI|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|BR|HR|TH|TD|TR)$/;

// A tag boundary needn't be a word boundary. Decode entities once and keep
// inline markup inside a word, while separating blocks, lines and table cells.
export function blockText(root: Element) {
  const parts: string[] = [];
  let node: Node | null = root.firstChild;
  while (node) {
    // Pronunciation guides belong above the base text, never inline
    // between its words in narration, search or the article length.
    const guide = (node.nodeName === "RT" || node.nodeName === "RP") && node.parentNode?.nodeName === "RUBY";
    if (node.nodeType === 3) parts.push(node.textContent ?? "");
    else if (BREAK.test(node.nodeName)) parts.push(" ");
    if (node.firstChild && !guide) {
      node = node.firstChild;
      continue;
    }
    while (node && node !== root && !node.nextSibling) {
      node = node.parentNode;
      if (node && BREAK.test(node.nodeName)) parts.push(" ");
    }
    node = node && node !== root ? node.nextSibling : null;
  }
  return parts.join("").replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
}

export function readingText(html: string) {
  const { document } = parseHTML("<html><body></body></html>");
  document.body.innerHTML = html;
  if (html.includes("data-keep-note")) removeFootnotes(document.body);
  return blockText(document.body);
}
