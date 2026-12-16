// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_PREFLIGHT_MAX_BYTES } from "@url-keep/shared";

const source = readFileSync(resolve(import.meta.dirname, "../../../packages/shared/Capture.js"), "utf8");
const script = new Function(source + "\nreturn ExtensionPreprocessingJS;")();

beforeEach(() => {
  document.documentElement.innerHTML = `
    <head><title>Live article</title></head>
    <body><article><h1>Live article</h1><p>Readable text.</p></article></body>
  `;
});

describe("Safari and Chrome page capture", () => {
  it("returns the live, signed-in article without touching the original page", () => {
    document.body.insertAdjacentHTML("beforeend", `
      <article>Subscriber text</article><input value="secret">
      <script>secret</script><textarea>secret</textarea><div contenteditable>secret</div>
      <script type="application/ld+json">{"author":"A"}</script>
    `);
    const done = vi.fn();
    script.run({ completionFunction: done });
    expect(done).toHaveBeenCalledTimes(1);
    const [page] = done.mock.calls[0];
    expect(page).toMatchObject({ url: location.href, title: "Live article" });
    expect(page.html).toContain("Subscriber text");
    expect(page.html).toContain('{"author":"A"}');
    expect(page.html).not.toContain("secret");
    expect(document.body.innerHTML).toContain("secret");
    expect(script.capture()).toEqual(page);
  });

  it("identifies interactive sidebars without sending their controls or values", () => {
    document.body.insertAdjacentHTML("beforeend",
      '<aside id="widget"><p>Offers</p><input value="secret"><button>Join</button></aside>' +
      '<aside id="method"><p>How we measured depth.</p></aside>');
    const html = script.capture().html as string;
    expect(html).toContain('<aside id="widget" data-keep-controls=""><p>Offers</p></aside>');
    expect(html).toContain('<aside id="method"><p>How we measured depth.</p></aside>');
    expect(html).not.toContain("secret");
    expect(document.querySelector("[data-keep-controls]")).toBeNull();
  });

  it("keeps the photo the browser loaded with its natural size and drops the alternatives", () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<picture><source srcset="https://cdn.example/wide.avif" type="image/avif">
         <img id="chosen" src="https://cdn.example/small.jpg" data-src="https://cdn.example/large.jpg" loading="lazy"
           srcset="https://cdn.example/large.jpg 1600w, https://cdn.example/huge.jpg 3200w" sizes="100vw"></picture>
       <img id="waiting" src="https://cdn.example/blur.jpg" data-src="https://cdn.example/real.jpg">
       <img id="placeholder" src="data:image/gif;base64,R0lGOD" data-src="https://cdn.example/lazy.jpg">
       <img id="plain" src="https://cdn.example/plain.jpg">`,
    );
    const loaded = (id: string, src: string, width: number, height: number) => {
      const image = document.getElementById(id)!;
      Object.defineProperty(image, "currentSrc", { value: src });
      Object.defineProperty(image, "naturalWidth", { value: width });
      Object.defineProperty(image, "naturalHeight", { value: height });
    };
    loaded("chosen", "https://cdn.example/large.jpg", 1600, 900);
    loaded("waiting", "https://cdn.example/blur.jpg", 20, 11);
    loaded("placeholder", "data:image/gif;base64,R0lGOD", 1, 1);
    const copy = new DOMParser().parseFromString(script.capture().html as string, "text/html");
    const html = (id: string) => copy.getElementById(id)!.outerHTML;
    expect(html("chosen")).toBe(
      '<img id="chosen" src="https://cdn.example/large.jpg" width="1600" height="900">',
    );
    expect(copy.querySelector("source")).toBeNull();
    // Not there yet: the real photo is still only named by the lazy loader.
    expect(html("waiting")).toBe(
      '<img id="waiting" src="https://cdn.example/blur.jpg" data-src="https://cdn.example/real.jpg">',
    );
    expect(html("placeholder")).toContain('data-src="https://cdn.example/lazy.jpg"');
    expect(html("placeholder")).not.toContain("width");
    expect(html("plain")).toBe('<img id="plain" src="https://cdn.example/plain.jpg">');
    expect(document.getElementById("chosen")!.getAttribute("srcset")).toContain("huge.jpg");
  });

  it("leaves oversized UTF-8 pages for URL extraction", () => {
    document.body.textContent = "é".repeat(CAPTURE_PREFLIGHT_MAX_BYTES / 2);
    expect(script.capture()).toEqual({ url: location.href, title: "Live article" });
  });

  it("completes even when serialization fails", () => {
    vi.spyOn(document.implementation, "createHTMLDocument").mockImplementationOnce(() => { throw Error(); });
    const done = vi.fn();
    script.run({ completionFunction: done });
    expect(done).toHaveBeenCalledWith({ url: location.href, title: "Live article" });
  });
});
