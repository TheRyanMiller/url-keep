// Match the app theme before the first paint, even when storage is disabled.
(() => {
  let theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  try {
    const saved = localStorage.getItem("url_keep_theme");
    if (saved === "dark" || saved === "light") theme = saved;
  } catch {}
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "dark" ? "#111111" : "#ffffff";
})();
