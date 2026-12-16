// Old captures can contain a block-level popup inside a paragraph's superscript.
// A browser will close the paragraph before the popup, so separate this specific
// saved shape *before* HTML parsing. The result still goes through sanitization.
export function separateSavedNotes(html: string) {
  if (!html.includes("<sup>") || !html.includes("<span>")) return html;
  const notes = new Map<string, string>();
  const body = html.replace(/<sup>(?:(?!<\/?sup>)[\s\S])*<\/sup>/g, (sup) => {
    const match = /^<sup>\s*(<a [^>]*href="[^"#]*#(?:user-content-)?(?:fn|footnote|note)[-_:]?[^"]*"[^>]*>)(\d{1,5})<\/a>\s*<span>\s*(<p>[\s\S]*<\/p>)\s*<\/span>\s*<\/sup>$/i.exec(sup);
    if (!match) return sup;
    const [, link, number, content] = match;
    if (notes.has(number) && notes.get(number) !== content) return sup;
    notes.set(number, content);
    return `<sup><a data-keep-ref="${number}" ${link.slice(3)}${number}</a></sup>`;
  });
  return body + Array.from(notes, ([number, content]) =>
    `<div data-keep-note="${number}">${content}</div>`).join("");
}

// Match only paired markers. The note can be shared by multiple references.
// Consumers may detach the note on the first visit, so index it once.
export function forEachFootnote(
  root: ParentNode,
  visit: (ref: Element, note: Element, id: string) => void,
) {
  const notes = new Map<string, Element>();
  for (const note of root.querySelectorAll("div[data-keep-note]")) {
    const number = note.getAttribute("data-keep-note")!;
    if (/^s?[1-9]\d{0,4}$/.test(number) && note.textContent?.trim() && !notes.has(number)) notes.set(number, note);
  }
  const supplements = new Map<Element, Element>();
  for (const ref of root.querySelectorAll('a[data-keep-ref^="s"]')) {
    const note = notes.get(ref.getAttribute("data-keep-ref")!);
    if (note && ref.textContent?.trim() && !ref.closest("pre, code, div[data-keep-note]")) supplements.set(ref, note);
  }
  // Bind citations inside a supplement before its HTML is copied into the panel.
  const parents = new Set(supplements.values());
  for (const ref of root.querySelectorAll("sup > a[data-keep-ref]")) {
    const id = ref.getAttribute("data-keep-ref")!;
    const note = notes.get(id);
    const label = ref.textContent?.trim();
    const parent = ref.closest("div[data-keep-note]");
    if (!note || id.startsWith("s") || ref.closest("pre, code") || (parent && !parents.has(parent)) ||
        (label !== id && label !== "[" + id + "]")) continue;
    visit(ref, note, id);
  }
  for (const [ref, note] of supplements) visit(ref, note, ref.getAttribute("data-keep-ref")!);
}

// Only shorten standalone web addresses. Leave named links and code alone.
export function webAddresses(value: string) {
  const matches: { start: number; address: string; label: string; href: string }[] = [];
  for (const match of value.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"“”]+/giu)) {
    let address = match[0].replace(/[.,:;!?\]}'’]+$/u, "");
    if (address.endsWith(")")) {
      const extra = address.split(")").length - address.split("(").length;
      if (extra > 0) address = address.slice(0, -Math.min(extra, /\)+$/.exec(address)![0].length));
    }
    try {
      const url = new URL(/^www\./i.test(address) ? "https://" + address : address);
      if (!url.hostname || url.username || url.password) continue;
      matches.push({ start: match.index, address, label: url.host.replace(/^www\./i, ""), href: url.href });
    } catch { /* Plain text. */ }
  }
  return matches;
}
