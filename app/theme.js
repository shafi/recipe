(() => {
  const system = matchMedia("(prefers-color-scheme: dark)");
  const key = "saffron.theme";
  let choice;
  try {
    choice = localStorage.getItem(key);
  } catch {
    // Private browsing may disable storage.
  }

  function apply() {
    const dark = choice ? choice === "dark" : system.matches;
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? "#121b18" : "#fbfaf6";
    const button = document.getElementById("theme");
    if (button) {
      button.setAttribute("aria-pressed", String(dark));
      button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
  }

  apply();
  system.addEventListener("change", apply);
  window.addEventListener("storage", (event) => {
    if (event.key === key) {
      choice = event.newValue;
      apply();
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    apply();
    document.getElementById("theme")?.addEventListener("click", () => {
      choice =
        document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      apply();
      try {
        localStorage.setItem(key, choice);
      } catch {
        // Keep this page's selection even if storage is unavailable.
      }
    });
  });
})();
