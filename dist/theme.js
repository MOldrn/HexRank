(() => {
  const preferenceKey = "hexrank-theme";
  const root = document.documentElement;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  let dark = true;

  try {
    dark = localStorage.getItem(preferenceKey) !== "light";
  } catch {
    // Theme changes still work for the current page when browser storage is unavailable.
  }

  function applyTheme() {
    root.dataset.theme = dark ? "dark" : "light";
    themeColor.content = dark ? "#191919" : "#eae1d2";
  }

  applyTheme();

  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.querySelector("#theme-toggle");
    toggle.setAttribute("aria-pressed", String(dark));
    toggle.hidden = false;
    toggle.addEventListener("click", () => {
      dark = !dark;
      applyTheme();
      toggle.setAttribute("aria-pressed", String(dark));
      try {
        localStorage.setItem(preferenceKey, dark ? "dark" : "light");
      } catch {
        // The selected theme remains active until the page is closed or reloaded.
      }
    });
  });
})();
