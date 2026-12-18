// Apply the saved appearance before the first paint, including offline launches.
// theme.ts owns these choices; this only has to agree with what it will apply.
(() => {
  const root = document.documentElement;
  const faces = { classic: "mono", press: "serif", calm: "sans" };
  // Page colors before the stylesheet loads. Keep in sync with styles.css.
  const pages = {
    graphite: ["#fcfcfb", "#0e0f11"],
    paper: ["#faf9f5", "#121110"],
    sage: ["#f5f7f5", "#101413"],
    atlantic: ["#f3f6f9", "#0e1218"],
    plum: ["#f9f4f6", "#120f11"],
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
