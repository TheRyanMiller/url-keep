import { parseHTML } from "linkedom";
import { forEachFootnote, separateSavedNotes } from "@url-keep/shared";

const NOTE_ID = /^(?:user-content-)?(?:fn|footnote|note|cite_note)(?:[-_:]|\d)/i;
const ENDNOTES = '[data-footnotes], .footnotes, .endnotes, [role="doc-endnotes"]';
const BACKLINK = '[data-footnote-backref], [role="doc-backlink"], .footnote-backref, .footnote-back';

// Capture the relationships before Readability removes IDs, classes and asides.
// Only move a note when a numeric reference and its local destination agree.
export function collectFootnotes(document: Document, base: URL) {
  const notes = new Map<string, { target: string; body: string }>();
  const removed = new Set<Element>();
  const sections = new Set<Element>();
  for (const el of document.querySelectorAll("[data-keep-ref], [data-keep-note]")) {
    el.removeAttribute("data-keep-ref");
    el.removeAttribute("data-keep-note");
  }
  const ids = new Map([...document.querySelectorAll("[id]")].map(el => [el.id, el]));
  for (const ref of document.querySelectorAll("a[href*='#']")) {
    if (ref.closest("pre, code, " + ENDNOTES)) continue;
    const label = ref.textContent?.trim() ?? "";
    const number = label.startsWith("[") && label.endsWith("]") ? label.slice(1, -1) : label;
    if (!/^[1-9]\d{0,4}$/.test(number) || ref.querySelector("img")) continue;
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
    const section = target?.closest(ENDNOTES);
    const numbered = sup || ref.querySelector("sup");
    if (!explicit && !(numbered && (NOTE_ID.test(id) || section || target?.matches('[role="doc-footnote"]')))) continue;
    const popup = sup?.querySelector(":scope > .footnote-pop, :scope > .footnote-popup, :scope > [role=tooltip]");
    const source = popup ?? target;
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
    if (section && !popup) sections.add(section);
  }
  for (const source of removed) source.remove();
  for (const section of sections) {
    if (!section.querySelector("li, p, img, table") &&
        /^(?:footnotes|endnotes|notes)?$/i.test(section.textContent?.trim() ?? "")) section.remove();
  }
  return notes;
}

export function appendFootnotes(html: string, notes: ReturnType<typeof collectFootnotes>) {
  if (!notes.size) return html;
  const { document } = parseHTML("<html><body></body></html>");
  document.body.innerHTML = html;
  const used = new Set([...document.querySelectorAll("a[data-keep-ref]")].map(a => a.getAttribute("data-keep-ref")));
  return html + Array.from(notes, ([number, note]) =>
    used.has(number) ? `<div data-keep-note="${number}">${note.body}</div>` : "").join("");
}

// The archive retains every citation. Only the spoken and timed versions omit them.
export function removeFootnotes(root: Element) {
  forEachFootnote(root, (ref, note) => {
    note.remove();
    ref.remove();
  });
}

export function readingText(html: string) {
  const content = separateSavedNotes(html);
  if (!content.includes("data-keep-note")) return html.replace(/<[^>]*>/g, " ");
  const { document } = parseHTML("<html><body></body></html>");
  document.body.innerHTML = content;
  removeFootnotes(document.body);
  return document.body.innerText;
}
