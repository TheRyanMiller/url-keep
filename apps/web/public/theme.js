// Apply the saved appearance before the first paint, including offline launches.
// theme.ts owns these choices; this only has to agree with what it will apply.
(() => {
  const root = document.documentElement;
  const faces = { classic: "mono", press: "serif", calm: "sans" };
  // Page colors before the stylesheet loads. Keep in sync with styles.css.
  const pages = {
    graphite: ["#fcfcfb", "#0e0f11"],
    paper: ["#fbf8f1", "#141210"],
    sage: ["#f4f8f4", "#0d1513"],
    atlantic: ["#f1f6fc", "#0a121d"],
    plum: ["#fcf3f6", "#150d14"],
  };
  let theme, style, face, palette;
  try {
    theme = localStorage.getItem("url_keep_theme");
    style = localStorage.getItem("url_keep_style");
    palette = localStorage.getItem("url_keep_palette");
    face = localStorage.getItem("url_keep_typeface");
  } catch {}
  if (theme !== "dark" && theme !== "light") {
    theme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  if (!Object.hasOwn(faces, style)) style = "classic";
  if (!Object.hasOwn(pages, palette)) palette = "graphite";
  root.dataset.theme = theme;
  root.dataset.palette = palette;
  root.dataset.style = style;
  root.dataset.typeface = Object.values(faces).includes(face) ? face : faces[style];

  // The browser's bars start in the chosen scheme even when the system is in the other one.
  const page = pages[palette][theme === "dark" ? 1 : 0];
  for (const bar of document.querySelectorAll('meta[name="theme-color"]')) bar.content = page;
})();
