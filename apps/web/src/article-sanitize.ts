import DOMPurify from "dompurify";
import {
  ARTICLE_ALLOWED_ATTRIBUTES,
  ARTICLE_SANITIZER_POLICY,
  forEachFootnote,
  tidyReaderMarkup,
  webAddresses,
} from "@url-keep/shared";

function cleanArticle(contentHtml: string, apiOrigin: string) {
  const sanitized = DOMPurify.sanitize(contentHtml, {
    ALLOWED_TAGS: [...ARTICLE_SANITIZER_POLICY.allowedTags],
    ALLOWED_ATTR: ARTICLE_ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  const template = document.createElement("template");
  template.innerHTML = sanitized;

  for (const element of template.content.querySelectorAll("*")) {
    if (!element.hasAttributes()) continue;
    const tag = element.tagName.toLowerCase();
    const allowed = ARTICLE_SANITIZER_POLICY.allowedAttributes[
      tag as keyof typeof ARTICLE_SANITIZER_POLICY.allowedAttributes
    ] ?? [];
    for (const attribute of [...element.attributes]) {
      const size = attribute.name === "width" || attribute.name === "height";
      if (
        !(allowed as readonly string[]).includes(attribute.name) ||
        (size && !/^\d{1,5}$/.test(attribute.value.trim()))
      ) {
        element.removeAttribute(attribute.name);
      }
    }
  }

  for (const link of template.content.querySelectorAll("a")) {
    const href = link.getAttribute("href");
    if (href && !hasAllowedScheme(href, apiOrigin)) {
      link.removeAttribute("href");
    }
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  }
  for (const image of template.content.querySelectorAll("img[src]")) {
    image.setAttribute("referrerpolicy", "no-referrer");
    image.setAttribute("loading", "lazy");
    if (!hasAllowedScheme(image.getAttribute("src") ?? "", apiOrigin)) {
      image.removeAttribute("src");
    }
  }
  return template;
}

export function sanitizeArticleHtml(contentHtml: string, apiOrigin: string) {
  return cleanArticle(contentHtml, apiOrigin).innerHTML;
}

function shortenAddresses(root: DocumentFragment) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (/(?:https?:\/\/|www\.)/i.test(node.data)) texts.push(node);
  }
  for (const node of texts) {
    if (node.parentElement?.closest("code, pre")) continue;
    const matches = webAddresses(node.data);
    if (!matches.length) continue;
    const link = node.parentElement?.closest("a");
    if (link) {
      if (matches.length === 1 && link.textContent?.trim() === matches[0].address && link.hasAttribute("href")) {
        node.data = node.data.replace(matches[0].address, matches[0].label);
      }
      continue;
    }
    for (const { start, address, label, href } of matches.reverse()) {
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.textContent = label;
      const tail = node.splitText(start);
      tail.splitText(address.length);
      tail.replaceWith(anchor);
    }
  }
}

function prepare(contentHtml: string, apiOrigin: string, preview: boolean, author?: string | null) {
  const template = cleanArticle(contentHtml, apiOrigin);
  const root = template.content;
  tidyReaderMarkup(root, author);
  shortenAddresses(root);
  const notes = new Map<string, string>();
  if (!preview) {
    forEachFootnote(root, (ref, note, id) => {
      if (!notes.has(id)) notes.set(id, note.innerHTML);
      note.remove();
      const button = document.createElement("button");
      button.type = "button";
      button.value = id;
      button.setAttribute("aria-haspopup", "dialog");
      if (id.startsWith("s")) {
        button.className = "reader-noteref reader-term";
        button.textContent = ref.textContent;
      } else {
        button.className = "reader-noteref";
        button.setAttribute("aria-label", "Note " + id);
        button.textContent = id;
      }
      ref.replaceWith(button);
    });
  }
  const images = Array.from(root.querySelectorAll("img[src]"), image => image.getAttribute("src")!);
  // Index the cleaned copy once, after removing notes. Generated targets keep duplicate
  // headings distinct and never rely on a publisher's URLs, IDs or markup.
  const sections: { title: string; level: number }[] = [];
  if (!preview) {
    for (const node of root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")) {
      const title = node.textContent?.replace(/\s+/g, " ").trim();
      if (!title || node.closest("blockquote, figure, table")) continue;
      node.dataset.section = String(sections.length);
      node.tabIndex = -1;
      sections.push({ title, level: Number(node.tagName[1]) });
    }
  }
  return { html: template.innerHTML, notes, images, sections };
}

// Switching between a few long reads should not reparse thousands of elements on every tap.
// Only the same signed-in library can reuse a result, and only for the exact same input.
type Prepared = ReturnType<typeof prepare>;
type Recent = { source: string; origin: string; preview: boolean; author?: string | null; size: number; result: Prepared };
const recent = new WeakMap<object, Recent[]>();
const characterBudget = 1_500_000;

export function prepareReaderContent(
  contentHtml: string, apiOrigin: string, preview = false, library?: object, author?: string | null,
) {
  if (!library) return prepare(contentHtml, apiOrigin, preview, author);
  const copies = recent.get(library) ?? [];
  const index = copies.findIndex(copy =>
    copy.origin === apiOrigin && copy.preview === preview && copy.author === author && copy.source === contentHtml);
  if (index >= 0) {
    const [hit] = copies.splice(index, 1);
    copies.unshift(hit);
    return hit.result;
  }
  const result = prepare(contentHtml, apiOrigin, preview, author);
  let size = contentHtml.length + result.html.length;
  for (const note of result.notes.values()) size += note.length;
  if (size <= characterBudget) {
    copies.unshift({ source: contentHtml, origin: apiOrigin, preview, author, size, result });
    let total = copies.reduce((sum, item) => sum + item.size, 0);
    while (copies.length > 6 || total > characterBudget) total -= copies.pop()!.size;
    recent.set(library, copies);
  }
  return result;
}

function hasAllowedScheme(value: string, baseUrl: string) {
  try {
    const protocol = new URL(value, baseUrl).protocol.replace(/:$/, "");
    return ARTICLE_SANITIZER_POLICY.allowedSchemes.some(
      (allowed) => allowed === protocol,
    );
  } catch {
    return false;
  }
}
