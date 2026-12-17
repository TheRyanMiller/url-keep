import type { XBlock, XPart } from "@url-keep/shared";
import { array, object, photo, snowflake, string, webLink, type ObjectMap } from "./value";

type Mark = { start: number; end: number; style: Omit<XPart, "text"> };

function marksForBlock(block: ObjectMap, entities: Map<string, ObjectMap>) {
  // Draft's raw format counts Unicode code points. Keep style and link ranges
  // independent so that a bold link can overlap an italic phrase.
  const chars = Array.from(string(block.text));
  const spans: Mark[] = [];
  const cuts = new Set([0, chars.length]);
  const ranges = [...array(block.inlineStyleRanges), ...array(block.entityRanges)];
  for (const range of ranges.slice(0, 256)) {
    const { offset, length, style, key } = object(range);
    if (
      typeof offset !== "number" ||
      typeof length !== "number" ||
      offset < 0 ||
      length < 1 ||
      !Number.isInteger(offset) ||
      !Number.isInteger(length) ||
      offset + length > chars.length
    )
      continue;
    const mark: Mark["style"] = {};
    switch (string(style).toLowerCase()) {
      case "bold":
        mark.bold = true;
        break;
      case "italic":
        mark.italic = true;
        break;
      case "strikethrough":
        mark.strike = true;
        break;
      case "code":
        mark.code = true;
        break;
      default: {
        const entry = entities.get(String(key));
        const data = object(entry?.data);
        const href = webLink(data.url || data.href);
        if (!href || entry?.type !== "LINK") continue;
        mark.href = href;
      }
    }
    spans.push({ start: offset, end: offset + length, style: mark });
    cuts.add(offset);
    cuts.add(offset + length);
  }
  const parts: XPart[] = [];
  let start = 0;
  for (const end of [...cuts].sort((a, b) => a - b)) {
    if (start === end) continue;
    const part: XPart = { text: chars.slice(start, end).join("") };
    for (const span of spans)
      if (span.start <= start && span.end >= end) Object.assign(part, span.style);
    parts.push(part);
    start = end;
  }
  return parts;
}

function atomic(entity: ObjectMap, media: Map<string, ObjectMap>): XBlock[] {
  const data = object(entity.data);
  switch (entity.type) {
    case "DIVIDER":
      return [{ kind: "divider", parts: [] }];
    case "TWEET": {
      const id = snowflake(data.tweetId || data.id);
      if (!id) break;
      return [
        {
          kind: "embed",
          parts: [{ text: "View embedded post on X ↗", href: "https://x.com/i/status/" + id }],
        },
      ];
    }
    case "CODE":
    case "CODE_BLOCK":
    case "MARKDOWN": {
      const text = string(data.code ?? data.markdown ?? data.text);
      if (text)
        return [
          { kind: "code", parts: [{ text: text.replace(/^```[^\n]*\n([\s\S]*?)\n```\s*$/, "$1") }] },
        ];
      break;
    }
    case "MEDIA":
      return array(data.mediaItems)
        .slice(0, 4)
        .flatMap((item) => {
          const id = snowflake(object(item).mediaId);
          const info = id && media.get(id);
          if (!info) return [];
          const url = photo(info.original_img_url ?? info.preview_image?.toString());
          if (!url) return [];
          const size = (n: unknown) => (typeof n === "number" && n > 0 && n <= 30000 ? n : 1);
          return [
            {
              kind: "media",
              parts: [],
              image: {
                url,
                video: info.__typename === "ApiVideo",
                alt: string(info.alt_text ?? info.altText).slice(0, 4096),
                width: size(info.original_img_width),
                height: size(info.original_img_height),
              },
            },
          ];
        });
  }
  return [];
}

const kinds = new Map<string, XBlock["kind"]>([
  ["header-one", "heading"],
  ["header-two", "heading"],
  ["header-three", "subheading"],
  ["header-four", "subheading"],
  ["header-five", "subheading"],
  ["header-six", "subheading"],
  ["unordered-list-item", "list"],
  ["ordered-list-item", "number"],
  ["blockquote", "quote"],
  ["code-block", "code"],
  ["unstyled", "paragraph"],
  ["paragraph", "paragraph"],
]);

export function articleBlocks(article: ObjectMap) {
  const content = object(article.content);
  const entities = new Map<string, ObjectMap>();
  for (const row of array(content.entityMap)) {
    const { key, value } = object(row);
    entities.set(String(key), object(value));
  }
  const media = new Map<string, ObjectMap>();
  for (const asset of array(article.media_entities)) {
    const item = object(asset);
    if (snowflake(item.media_id)) media.set(String(item.media_id), object(item.media_info));
  }
  const input = array(content.blocks);
  const blocks: XBlock[] = [];
  let partial = input.length > 2000;
  const counters: number[] = [];
  for (const item of input.slice(0, 2000)) {
    const raw = object(item);
    const depth = Math.min(5, Math.max(0, typeof raw.depth === "number" ? Math.trunc(raw.depth) : 0));
    const kind = kinds.get(string(raw.type)) ?? "paragraph";
    counters.length = kind === "number" ? depth + 1 : depth;
    if (raw.type === "atomic") {
      const key = String(object(array(raw.entityRanges)[0]).key);
      const elements = atomic(entities.get(key) ?? {}, media);
      if (elements.length) blocks.push(...elements);
      else {
        partial = true;
        blocks.push({ kind: "embed", parts: [{ text: "Attachment available on X" }] });
      }
      continue;
    }
    if (typeof raw.text !== "string") {
      partial = true;
      continue;
    }
    if (!raw.text.trim() && kind !== "code") continue;
    const parts = marksForBlock(raw, entities);
    if (kind === "number") counters[depth] = (counters[depth] || 0) + 1;
    blocks.push({
      kind,
      parts,
      depth: depth || undefined,
      number: kind === "number" ? counters[depth] : undefined,
    });
  }
  return { blocks, preview: !blocks.length || partial };
}
