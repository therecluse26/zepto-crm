// Sets the theme before the first paint. It is a file, not an inline script, because the
// Content-Security-Policy allows only scripts from this origin.
(function () {
  var saved = null;
  try {
    saved = localStorage.getItem("theme");
  } catch {
    // Storage is blocked. The system setting decides.
  }
  var dark = saved ? saved === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
