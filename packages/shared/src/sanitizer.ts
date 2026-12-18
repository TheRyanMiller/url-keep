export const ARTICLE_SANITIZER_POLICY = {
  allowedTags: [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "a",
    "img",
    "blockquote",
    "pre",
    "code",
    "em",
    "strong",
    "b",
    "i",
    "br",
    "hr",
    "figure",
    "figcaption",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "sup",
    "sub",
    "ruby",
    "rt",
    "rp",
    "del",
    "div",
    "span",
  ],
  allowedAttributes: {
    a: ["href", "title", "target", "rel", "data-keep-ref"],
    div: ["data-keep-note"],
    // Width and height let readers reserve a photo's space before it loads.
    img: ["src", "alt", "title", "width", "height"],
  },
  allowedSchemes: ["http", "https"],
} as const;

export const ARTICLE_ALLOWED_ATTRIBUTES = [
  ...new Set(Object.values(ARTICLE_SANITIZER_POLICY.allowedAttributes).flat()),
];

// A temporary access check can be the first paragraph in an otherwise readable
// snapshot. Recognize the publisher's explicit message before removing it.
const ACCESS_NOTICE = /^(?:you have a preview(?: view)? of this (?:article|story) while we (?:are checking|verify) your access[.!]?|(?:we are|we[’']re) (?:checking|verifying) your access[.!]?\s*when we have confirmed (?:your )?access,? the full article content will load\.?)/i;

export function hasAccessNotice(text: string) {
  return ACCESS_NOTICE.test(text.trimStart().replace(/\s+/g, " "));
}

// Keep prose and quotations. Only discard standalone interface text.
export function isAccessLabel(text: string) {
  const line = text.trim().replace(/\s+/g, " ");
  const rest = line.replace(ACCESS_NOTICE, "").trim();
  return (rest !== line && !rest) ||
    /^when we have confirmed (?:your )?access,? the full article content will load\.?$/i.test(rest) ||
    /^[·•]\s*\d{1,3}:\d{2}\s*min$/i.test(line);
}

// Only a trailing annotation on an already named link. Never strip hidden
// text globally: it may be the only label for an icon or a footnote.
const HIDDEN_LABEL =
  ".sr-only, .visually-hidden, .visuallyhidden, .screen-reader-only, .screen-reader-text";
const WINDOW_HINT = /[(\[]\s*opens?\s+in\s+(?:a\s+)?new\s+(?:window|tab)\s*[)\]]$/i;

// A publisher may put a zero-width space or word joiner between the label and its icon.
function trimLinkEnd(value: string) {
  let end = value.length;
  while (end && /[\s\u200b\u2060]/u.test(value[end - 1])) end--;
  return value.slice(0, end);
}

export function removeLinkHint(link: Element) {
  if (!link.hasAttribute("href") || link.closest("pre, code")) return;
  let tail = link.lastChild;
  while (
    tail &&
    (tail.nodeType === 8 || (tail.nodeType === 3 && !trimLinkEnd(tail.textContent ?? "")))
  ) {
    tail = tail.previousSibling;
  }
  if (!tail) return;
  const element = tail.nodeType === 1 ? (tail as Element) : null;
  if (element?.matches("code, pre") || element?.querySelector("code, pre, img")) return;

  // A hidden description may be the only identifying part of a link.
  // Strip only a recognized window hint, regardless of the link target.
  const text = trimLinkEnd(tail.textContent ?? "");
  const hiddenHint =
    element?.matches(HIDDEN_LABEL) &&
    /^(?:opens? in (?:a )?new (?:window|tab)|öffnet in neuem (?:fenster|tab)|s['’]ouvre dans (?:un nouvel onglet|une nouvelle fenêtre))$/i.test(
      text.trimStart().replace(/^[(\[]|[)\]]$/g, ""),
    );
  const hint = hiddenHint ? text : WINDOW_HINT.exec(text)?.[0];
  if (!hint) return;
  const label = trimLinkEnd(link.textContent ?? "").slice(0, -hint.length);
  if (!trimLinkEnd(label)) return;

  const rest = trimLinkEnd(text.slice(0, -hint.length));
  if (rest && element) return; // Never flatten formatted content to edit a label.
  while (link.lastChild !== tail) link.lastChild!.remove();
  if (rest) {
    tail.textContent = rest;
  } else {
    const previous = tail.previousSibling;
    if (previous?.nodeType === 3) previous.textContent = trimLinkEnd(previous.textContent ?? "");
    tail.remove();
  }
}
