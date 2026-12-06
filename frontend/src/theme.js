/**
 * Light and dark theme (#13). The page follows the system setting (prefers-color-scheme)
 * until the user presses the header's theme button; from then on their choice is kept
 * in localStorage and used on every visit. The theme is set as
 * `<html data-theme="light|dark">`, which styles.css reads.
 * @module theme
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "./browserStorageKeyPrefix.js";
import { getStorage, storageGet, storageSet } from "./util.js";

/** Where the user's own choice is kept. */
export const THEME_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}theme`;

/** The browser bar colour of each theme (`<meta name="theme-color">`). */
export const THEME_COLORS = Object.freeze({
  light: "#ffffff",
  dark: "#111b29",
});

/** The media query that says the system prefers dark mode. */
const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/**
 * The theme the user chose before, if any.
 * @param {Storage|null} storage - where the choice is kept
 * @returns {"light"|"dark"|null} - the saved theme, or null when there is none
 */
export function savedTheme(storage) {
  const theme = storageGet(storage, THEME_STORAGE_KEY);
  return theme === "light" || theme === "dark" ? theme : null;
}

/**
 * Show one theme: set it on the page, the toggle button and the browser bar colour.
 * @param {{pageDocument: Document, toggle: HTMLElement}} page - the page and its toggle
 * @param {"light"|"dark"} theme - the theme to show
 * @returns {void}
 */
function applyTheme({ pageDocument, toggle }, theme) {
  pageDocument.documentElement.dataset.theme = theme;
  toggle.setAttribute("aria-pressed", String(theme === "dark"));
  const themeColor = pageDocument.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = THEME_COLORS[theme];
}

/**
 * Start the theme: show the saved or system theme, follow system changes until the
 * user chooses, and switch (and remember the choice) when the toggle is pressed.
 * @param {{toggle: HTMLElement|null, pageDocument?: Document,
 *   storage?: Storage|null, matchMedia?: (query: string) => MediaQueryList}} options -
 *   the theme button (#theme-toggle); the page, the storage and matchMedia are
 *   injected for tests
 * @returns {void}
 */
export function initializeTheme({
  toggle,
  pageDocument = globalThis.document,
  storage = getStorage("localStorage"),
  matchMedia = globalThis.matchMedia?.bind(globalThis),
}) {
  if (!toggle) return;
  const page = { pageDocument, toggle };
  const systemScheme = matchMedia?.(DARK_SCHEME_QUERY);
  let chosen = savedTheme(storage);
  applyTheme(page, chosen ?? (systemScheme?.matches ? "dark" : "light"));
  systemScheme?.addEventListener?.("change", ({ matches }) => {
    if (!chosen) applyTheme(page, matches ? "dark" : "light");
  });
  toggle.addEventListener("click", () => {
    const isDark = pageDocument.documentElement.dataset.theme === "dark";
    chosen = isDark ? "light" : "dark";
    storageSet(storage, THEME_STORAGE_KEY, chosen);
    applyTheme(page, chosen);
  });
}
