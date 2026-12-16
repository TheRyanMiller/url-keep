import DOMPurify from "dompurify";
import {
  ARTICLE_ALLOWED_ATTRIBUTES,
  ARTICLE_SANITIZER_POLICY,
  forEachFootnote,
  removeLinkHint,
  separateSavedNotes,
  webAddresses,
} from "@url-keep/shared";

function cleanArticle(contentHtml: string, apiOrigin: string) {
  const sanitized = DOMPurify.sanitize(separateSavedNotes(contentHtml), {
    ALLOWED_TAGS: [...ARTICLE_SANITIZER_POLICY.allowedTags],
    ALLOWED_ATTR: ARTICLE_ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  const template = document.createElement("template");
  template.innerHTML = sanitized;

  for (const element of template.content.querySelectorAll("*")) {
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
    removeLinkHint(link);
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
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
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

export function prepareReaderContent(contentHtml: string, apiOrigin: string, preview = false) {
  const template = cleanArticle(contentHtml, apiOrigin);
  const root = template.content;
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
  return { html: template.innerHTML, notes };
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
