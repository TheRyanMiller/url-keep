// Safari requires this global in a classic script. Chrome bundles the same code
// inside an isolated expression and calls capture() directly.
var ExtensionPreprocessingJS = {
  capture() {
    const page = { url: location.href, title: document.title.trim().slice(0, 300) };
    try {
      // Work in a detached, inert document. Keep structured article metadata,
      // but omit app state, form values and editable drafts before transport.
      const inert = document.implementation.createHTMLDocument("");
      const root = inert.importNode(document.documentElement, true);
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
