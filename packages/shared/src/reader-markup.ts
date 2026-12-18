import { removeLinkHint } from "./sanitizer";

// Saved copies have lost the publisher's CSS, classes and <time> tags. Use the
// remaining structure both on extraction and when opening an older download.
// Never infer spaces between arbitrary spans. A word can cross several of them.
const VERBATIM = "pre, code, table, blockquote, [data-keep-note], [data-keep-ref]";
const UPDATE = /(?:last\s+)?(?:updated|modified|revised|actualizad[oa]|atualizad[oa]|mis à jour|aktualisiert|aangepast)(?!\p{L})/iu;
const WHEN = /\d{1,2}[:.]\d{2}|\b(?:19|20)\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/;
const CREDIT = /^((?:(?:photo|image|illustration|video|picture|graphic)\s+)?(?:credits?|source|photo|photograph|illustration|image|courtesy)(?:\s+by)?)(\s*[:：]|\.{3}|…)/i;

function textParts(element: Element) {
  const walker = element.ownerDocument.createTreeWalker(element, 4 /* SHOW_TEXT */);
  const parts: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) parts.push(node as Text);
  return parts;
}

function separateCredit(caption: Element) {
  if (caption.querySelector("code, pre, table, blockquote")) return;
  const parts = textParts(caption);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const label = part.data.trimStart();
    const previous = parts[i - 1], next = parts[i + 1];
    const match = CREDIT.exec(label);
    if (!match || (!previous && !next && label === match[0])) continue;
    // A credit label, its attribution and the photo description are often
    // different runs. Edit only the label so links and emphasis survive.
    const rest = label.slice(match[0].length);
    const leading = part.data.slice(0, part.data.length - label.length);
    const gap = previous && !/\s$/.test(previous.data) && !leading ? " " : leading;
    const dots = match[2] === "..." || match[2] === "…";
    // Treat ellipses as punctuation in prose unless this is a standalone
    // label or a credit explicitly joined to the photographer's name.
    if (dots && !rest && !next) continue;
    if (dots && rest && (!/credits?/i.test(match[1]) || /^\s/.test(rest))) continue;
    const space = /^\S/.test(rest || next?.data || "") ? " " : "";
    part.data = gap + match[1] + (dots ? ":" : match[2]) + space + rest;
  }
}

function insertGap(block: Element, offset: number, gap: string) {
  for (const part of textParts(block)) {
    if (offset < part.data.length) {
      if (!offset && part.parentNode) {
        // Keep the separator outside a linked or emphasized update.
        let run: Node = part;
        while (!run.previousSibling && run.parentNode && run.parentNode !== block) run = run.parentNode;
        run.parentNode?.insertBefore(block.ownerDocument.createTextNode(gap), run);
      } else {
        part.insertData(offset, gap);
      }
      return;
    }
    offset -= part.data.length;
  }
}

function separateDates(block: Element) {
  const text = block.textContent ?? "";
  if (text.length > 150 || block.querySelector("br, code, sup, sub, img, [data-keep-ref], ruby")) return;
  const update = UPDATE.exec(text);
  if (!update) return;
  const before = text.slice(0, update.index);
  const after = text.slice(update.index + update[0].length);
  if (!WHEN.test(after)) return;
  if (/^:?\d/.test(after) && (WHEN.test(before) || (!before.trim() && /^:?\d{1,2}:\d{2}/.test(after))))
    insertGap(block, text.length - after.length + Number(after.startsWith(":")), " ");
  if (WHEN.test(before) && /(?:\d|\b[A-Z]{2,5}|[ap]\.m\.)$/.test(before))
    insertGap(block, before.length, " · ");
}

function line(el: Element) {
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

const READING_TOOLS = /^(?:toggle (?:dark|light) mode|(?:dark|light) mode toggle|toggle (?:color )?theme|(?:change |adjust )?(?:text|font) size)$/i;
const ARCHIVE = /^(?:see|view|show|browse) all (?:posts|articles|stories)$/i;

function tidyOpening(block: Element, opening: boolean) {
  separateDates(block);
  if (!opening || block.querySelector("img, code, sup, [data-keep-ref], ruby")) return;
  if (READING_TOOLS.test(line(block))) {
    block.remove();
    return;
  }
  const link = block.querySelector("a");
  if (link && ARCHIVE.test(line(link)) && block.childElementCount === 1 &&
      /^\s*(?:\d{4} \p{L}{3,10} \d{1,2}|\d{4}-\d{2}-\d{2})\s*$/u.test(block.firstChild?.textContent ?? "")) {
    link.remove();
  }
}

// Some saved articles end in a print citation broken across many paragraphs,
// a reader questionnaire with all the controls stripped, or an author card.
// Require a self-contained unit at the end, never a phrase within a story.
function isEndMatter(box: Element, authors: string[]) {
  const text = line(box);
  if (!text || text.length > 2500 || box.querySelector(VERBATIM + ", img, figure, hr, h1, h2, h3, h4, h5, h6, sup, sub, ruby")) return false;
  if ([...box.querySelectorAll("p")].some(p => /^(?:correction|clarification|(?:editor|author)[’']s note)\b/i.test(line(p)))) return false;
  const links = [...box.querySelectorAll("a")];
  if (links.length && /^\d[\d,]* comments?$/i.test(text)) return true;
  if (text.length < 600 && /^(?:(?:a |the )?version\b.{0,64}\bin print\b|(?:the )?print (?:edition|version)\b)/i.test(text) &&
      links.length >= 2 && links.length <= 5 && text.endsWith(line(links[links.length - 1])) &&
      links.some(link => /^(?:order |buy )?reprints?$/i.test(line(link))) &&
      links.some(link => /^(?:subscribe|subscriptions|print edition)$/i.test(line(link)))) return true;

  if (text.length < 450 && box.tagName === "P" && box.parentElement?.childElementCount === 1 && authors.some(name => {
    if (!text.startsWith(name + " ")) return false;
    const rest = text.slice(name.length + 1);
    return /^(?:(?:covers|reports|writes)\b.{0,150}\bfor\b|is (?:a|an|the) (?:[\p{L}’'-]+ ){0,5}(?:reporter|editor|writer|correspondent|columnist|journalist)\b)/iu.test(rest);
  })) return true;
  if (box.tagName === "P") return false;
  const paragraphs = [...box.querySelectorAll("p")].map(line);
  const last = paragraphs.at(-1);
  if (!last || !text.startsWith(paragraphs[0])) return false;
  // A stripped form may finish with a list of submission terms. If a
  // container also holds prose outside the form, try a smaller group.
  const list = box.querySelector("ul");
  const compact = (value: string) => value.replace(/\s+/g, "");
  if (compact(text) !== compact(paragraphs.join("") + (list ? line(list) : ""))) return false;
  if (paragraphs.length >= 4 && paragraphs[0].endsWith("?") &&
      paragraphs.filter(p => /^0 (?:words|characters)$/i.test(p)).length >= 2 &&
      /\b(?:submit|submission)\b/i.test(last) && /\bterms\b/i.test(last)) return true;
  return !list && paragraphs.length >= 2 && paragraphs.length <= 4 && text.length < 200 &&
    paragraphs.every(p => p.length < 90) &&
    paragraphs.filter(p => /^(?:get|add|save|start|try|subscribe|join|upgrade)\b/i.test(p)).length >= 2 &&
    /\bsubscription\b/i.test(text) && /\b(?:savings|trial|discount|offer)\b/i.test(text);
}

function trimEnd(root: ParentNode, author?: string | null) {
  const story: Element | undefined = [...root.querySelectorAll("p")].find(p => line(p).length >= 80 && !p.closest(VERBATIM + ", figure"));
  if (!story) return;
  const authors = (author ?? "").replace(/^by\s+/i, "").split(/\s*(?:,|\||&| and )\s*/).filter(name => name.includes(" "));
  // Stop at the first non-footer sibling. Don't cross a correction, a source
  // list, a figure, or even an unwrapped text node. Keep appended notes intact.
  const trim = (container: ParentNode, depth: number): boolean => {
    for (const child of [...container.childNodes].reverse()) {
      if (child.nodeType !== 1) {
        if (child.nodeType === 3 && child.textContent?.trim()) return false;
        continue;
      }
      const el = child as Element;
      if (el.matches("[data-keep-note]")) continue;
      if (!el.matches("p, div, section, footer, aside")) return false;
      if ((!el.contains(story) && isEndMatter(el, authors)) ||
          (depth < 16 && el.tagName !== "P" && trim(el, depth + 1) && !el.childElementCount)) el.remove();
      else return false;
    }
    return true;
  };
  trim(root, 0);
}

export function tidyReaderMarkup(root: ParentNode, author?: string | null) {
  for (const link of root.querySelectorAll("a[href]")) {
    if (!link.closest(VERBATIM)) removeLinkHint(link);
  }
  for (const caption of root.querySelectorAll("figcaption")) {
    if (!caption.closest(VERBATIM)) separateCredit(caption);
  }
  let remaining = 6, opening = true;
  for (const block of root.querySelectorAll("p, div, header")) {
    if (block.querySelector("p, div, header, figure, table, ul, ol, pre, blockquote, h1, h2, h3, h4, h5, h6") ||
        block.closest(VERBATIM + ", figure, li")) continue;
    tidyOpening(block, opening);
    if (line(block).length >= 80) opening = false;
    if (!--remaining) break;
  }
  trimEnd(root, author);
}
