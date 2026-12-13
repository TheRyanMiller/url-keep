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

  it("keeps the photo the browser loaded and its natural size", () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<img id="lazy" src="data:image/gif;base64,R0lGOD" data-src="https://cdn.example/small.jpg">
       <img id="plain" src="https://cdn.example/plain.jpg">`,
    );
    const lazy = document.getElementById("lazy")!;
    Object.defineProperty(lazy, "currentSrc", { value: "https://cdn.example/large.jpg" });
    Object.defineProperty(lazy, "naturalWidth", { value: 1600 });
    Object.defineProperty(lazy, "naturalHeight", { value: 900 });
    const html = script.capture().html as string;
    expect(html).toContain('src="https://cdn.example/large.jpg"');
    expect(html).toContain('width="1600" height="900"');
    expect(html).toContain('src="https://cdn.example/plain.jpg"');
    expect(lazy.getAttribute("src")).toMatch(/^data:/);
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
