// Safari requires this global in a classic script. Chrome bundles the same code
// inside an isolated expression and calls capture() directly.
var ExtensionPreprocessingJS = {
  capture() {
    const page = { url: location.href, title: document.title.trim().slice(0, 300) };
    // Never copy a signed-in timeline or an article composer to the server.
    const address = new URL(page.url);
    if (/^(?:(?:www|mobile|m)\.)?(x\.com|twitter\.com|fxtwitter\.com|fixupx\.com)$/i.test(address.hostname) &&
        /^\/(?:[a-z0-9_]{1,15}\/(?:status|article)|i\/web\/status)\/\d+(?:\/|$)/i.test(address.pathname)) {
      return page;
    }
    try {
      // Work in a detached, inert document. Keep structured article metadata,
      // but omit app state, form values and editable drafts before transport.
      const inert = document.implementation.createHTMLDocument("");
      const root = inert.importNode(document.documentElement, true);
      // Keep the photo the browser chose and loaded together with its shape, and drop the
      // alternatives it passed over, so the server cannot pair that shape with another file.
      // An image still waiting on a lazy loader keeps its markup as the page wrote it.
      const live = document.documentElement.querySelectorAll("img");
      const copies = root.querySelectorAll("img");
      // Resolves a relative address the way the page does, and never throws.
      const link = document.createElement("a");
      if (live.length === copies.length) {
        live.forEach((image, index) => {
          const loaded = image.currentSrc || "";
          if (!/^https:/.test(loaded) || !image.naturalWidth || !image.naturalHeight) return;
          const lazy = [...image.attributes].filter(
            ({ name, value }) => /^data-.*(src|srcset|original|url)$/.test(name) && value.trim(),
          );
          const names = (value) =>
            value.split(/\s+/).some((part) => ((link.href = part.replace(/,$/, "")), link.href === loaded));
          if (!lazy.every(({ value }) => names(value))) return;
          const copy = copies[index];
          copy.setAttribute("src", loaded);
          copy.setAttribute("width", String(image.naturalWidth));
          copy.setAttribute("height", String(image.naturalHeight));
          for (const name of ["srcset", "sizes", "loading", ...lazy.map(({ name }) => name)]) {
            copy.removeAttribute(name);
          }
          if (copy.parentElement?.tagName === "PICTURE") {
            copy.parentElement.querySelectorAll("source").forEach((source) => source.remove());
          }
        });
      }
      // After stripping controls a share or signup widget can look like a prose note.
      for (const aside of root.querySelectorAll("aside[id]")) {
        if (aside.querySelector("button,input,textarea,select,iframe")) aside.setAttribute("data-keep-controls", "");
      }
      root
        .querySelectorAll(
          'script:not([type="application/ld+json"]),style,link,iframe,object,embed,' +
            'input,textarea,select,button,[contenteditable]:not([contenteditable="false"]),' +
            'meta[name*="token" i],meta[name*="csrf" i],template',
        )
        .forEach((node) => node.remove());
      const html = root.outerHTML;
      const limit = 4.5 * 1024 * 1024;
      if (html.length <= limit && new TextEncoder().encode(html).byteLength <= limit) {
        page.html = html;
      }
    } catch {
      // Even if the page cannot be serialized, Safari must receive a result.
    }
    return page;
  },

  run(args) {
    args.completionFunction(this.capture());
  },
};
