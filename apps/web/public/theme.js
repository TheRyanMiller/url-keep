// Applies the saved theme before first paint. src/theme.ts owns the same rules.
(function () {
  var theme = "light";
  try {
    var stored = window.localStorage.getItem("url_keep_theme");
    if (stored === "light" || stored === "dark") theme = stored;
    else if (stored === null && window.localStorage.getItem("url_keep_reader_theme") === "dark")
      theme = "dark";
    else if (window.matchMedia("(prefers-color-scheme: dark)").matches) theme = "dark";
  } catch (error) {}
  document.documentElement.dataset.theme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#111111" : "#ffffff");
})();
