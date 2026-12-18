// Resolve lazy and responsive image sources before Readability or the
// sanitizer removes their size and layout hints.
const MAX_IMAGE_WIDTH = 1600;
const PLACEHOLDER_SOURCE =
  /^(?:data:|\{|\[)|placeholder|blank\.(?:gif|png)|spacer\.|transparent\.(?:gif|png)|\/1x1[./]|lazy[-_]?load/i;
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

// Lazy loaders sometimes store a map of crops in data-src. Only take an
// explicit default. Otherwise a JSON object becomes a bogus relative URL.
function imageAddress(value: string | null) {
  let src = value?.trim();
  if (src?.startsWith("{")) {
    try {
      const data = JSON.parse(src);
      const candidate = data.default ?? data;
      const address = typeof candidate === "string" ? candidate : candidate.src ?? candidate.url;
      src = typeof address === "string" ? address.trim() : undefined;
    } catch { return null; }
  }
  return src && !PLACEHOLDER_SOURCE.test(src) ? src : null;
}

function bestFromSrcset(value: string | null) {
  if (!value) return null;
  const candidates = value
    // Commas are legal inside a URL. A descriptor can also end directly
    // at the comma, with no space before the next candidate.
    .replace(/(\s\d+(?:\.\d+)?[wx]),(?=\S)/g, "$1, ")
    .split(/,\s+/)
    .map((part) => {
      const [url, descriptor = "1x"] = part.trim().split(/\s+/);
      const size = Number.parseFloat(descriptor);
      return {
        src: url,
        width: descriptor.endsWith("w") ? size : null,
        density: descriptor.endsWith("x") ? size : null,
      };
    })
    .filter((candidate) => candidate.src && !PLACEHOLDER_SOURCE.test(candidate.src));
  if (!candidates.length) return null;
  const sized = candidates.filter((candidate) => candidate.width);
  if (sized.length) {
    const fitting = sized.filter((candidate) => candidate.width! <= MAX_IMAGE_WIDTH);
    const pool = fitting.length ? fitting : sized;
    return pool.reduce((best, candidate) =>
      (fitting.length ? candidate.width! > best.width! : candidate.width! < best.width!)
        ? candidate
        : best,
    );
  }
  const dense = candidates.filter((candidate) => (candidate.density ?? 1) <= 2);
  return (dense.length ? dense : candidates).reduce((best, candidate) =>
    (candidate.density ?? 1) > (best.density ?? 1) ? candidate : best,
  );
}

function imageSource(image: Element): { src: string; width?: number | null; source?: Element } | null {
  const own =
    bestFromSrcset(image.getAttribute("srcset")) ??
    bestFromSrcset(image.getAttribute("data-srcset")) ??
    bestFromSrcset(image.getAttribute("data-lazy-srcset"));
  if (own) return own;
  const picture = image.parentElement?.tagName === "PICTURE" ? image.parentElement : null;
  for (const source of picture?.querySelectorAll("source") ?? []) {
    const type = source.getAttribute("type");
    if (type && !/^image\/(?:jpeg|jpg|png|webp|avif|gif)$/i.test(type)) continue;
    if (isTinyImage(source)) continue;
    const candidate =
      bestFromSrcset(source.getAttribute("srcset")) ??
      bestFromSrcset(source.getAttribute("data-srcset"));
    if (candidate) return { ...candidate, source };
  }
  for (const name of LAZY_SOURCES) {
    const src = imageAddress(image.getAttribute(name));
    if (src) return { src };
  }
  const src = imageAddress(image.getAttribute("src"));
  return src ? { src } : null;
}

// Some lazy loaders put a tiny image's aspect ratio in width and height.
// Require a real responsive source and caption or alt text. Never promote
// a 1px beacon, an icon or a tracking URL.
function restorePlaceholderSize(image: Element, selected: ReturnType<typeof imageSource>) {
  if (!selected?.width || selected.width < 320 || selected.width > 9999 ||
      !PLACEHOLDER_SOURCE.test(image.getAttribute("src") ?? "") ||
      (!image.getAttribute("alt")?.trim() && !image.closest("figure")?.querySelector("figcaption"))) return;
  const width = imageDimension(image, "width"), height = imageDimension(image, "height");
  if (!width || !height || Math.min(width, height) < 2 || Math.max(width, height) >= 64 ||
      width / height < 0.25 || width / height > 4) return;
  image.setAttribute("width", String(selected.width));
  image.setAttribute("height", String(Math.round(selected.width * height / width)));
}

export function imageDimension(image: Element, name: "width" | "height") {
  const value = image.getAttribute(name);
  return value && /^\d{1,5}$/.test(value.trim()) ? Number(value) : null;
}

function isTinyImage(image: Element) {
  const width = imageDimension(image, "width");
  const height = imageDimension(image, "height");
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

export function prepareArticleImages(document: Document) {
  for (const image of [...document.querySelectorAll("img")]) {
    const selected = imageSource(image);
    restorePlaceholderSize(image, selected);
    if (!selected || isJunkImage(image, selected.src)) {
      image.remove();
      continue;
    }
    image.setAttribute("src", selected.src);
    // The selected crop can have a different aspect ratio from the fallback.
    if (selected.source) {
      const width = imageDimension(selected.source, "width");
      const height = imageDimension(selected.source, "height");
      if (width && height) {
        image.setAttribute("width", String(width));
        image.setAttribute("height", String(height));
      }
    }
    for (const name of ["srcset", "data-srcset", "data-lazy-srcset", "sizes", "loading"]) {
      image.removeAttribute(name);
    }
  }
  for (const source of [...document.querySelectorAll("picture source")]) source.remove();
}
