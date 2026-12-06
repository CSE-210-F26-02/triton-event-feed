/**
 * src/theme.js (#13): the page follows the system theme until the user picks one with
 * the header button; the choice is remembered.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  THEME_COLORS,
  THEME_STORAGE_KEY,
  initializeTheme,
  savedTheme,
} from "../src/theme.js";

/**
 * A storage double backed by a Map.
 * @param {Record<string, string>} [entries] - what it holds at first
 * @returns {Storage} - the storage
 */
function memoryStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

/**
 * A matchMedia double for the dark-scheme query, whose answer can change.
 * @param {boolean} prefersDark - the system's first answer
 * @returns {{matchMedia: Function, change: (matches: boolean) => void}} - the double,
 *   and a function that changes the system setting
 */
function systemScheme(prefersDark) {
  const query = new EventTarget();
  query.matches = prefersDark;
  return {
    matchMedia: () => query,
    change(matches) {
      query.matches = matches;
      query.dispatchEvent(Object.assign(new Event("change"), { matches }));
    },
  };
}

/**
 * Put a theme-color meta tag and a toggle in the page.
 * @returns {HTMLButtonElement} - the toggle
 */
function setUpPage() {
  document.head.innerHTML = '<meta name="theme-color" content="#ffffff">';
  const toggle = document.createElement("button");
  document.body.append(toggle);
  return toggle;
}

const theme = () => document.documentElement.dataset.theme;
const themeColor = () =>
  document.querySelector('meta[name="theme-color"]').content;

describe("theme", () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    delete document.documentElement.dataset.theme;
  });

  it("follows the system setting until the user chooses", () => {
    const toggle = setUpPage();
    const system = systemScheme(true);
    initializeTheme({ toggle, storage: memoryStorage(), ...system });
    expect(theme()).toBe("dark");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(themeColor()).toBe(THEME_COLORS.dark);
    system.change(false);
    expect(theme()).toBe("light");
    expect(themeColor()).toBe(THEME_COLORS.light);
  });

  it("remembers the user's choice and stops following the system", () => {
    const toggle = setUpPage();
    const storage = memoryStorage();
    const system = systemScheme(false);
    initializeTheme({ toggle, storage, ...system });
    toggle.click();
    expect(theme()).toBe("dark");
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    system.change(false);
    expect(theme()).toBe("dark");
    toggle.click();
    expect(theme()).toBe("light");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("starts from a saved choice over the system setting", () => {
    const toggle = setUpPage();
    initializeTheme({
      toggle,
      storage: memoryStorage({ [THEME_STORAGE_KEY]: "light" }),
      ...systemScheme(true),
    });
    expect(theme()).toBe("light");
  });

  it("ignores a saved value that is not a theme, and works without storage", () => {
    expect(savedTheme(memoryStorage({ [THEME_STORAGE_KEY]: "blue" }))).toBe(
      null,
    );
    expect(savedTheme(null)).toBe(null);
    const toggle = setUpPage();
    initializeTheme({ toggle, storage: null, matchMedia: undefined });
    expect(theme()).toBe("light");
    toggle.click();
    expect(theme()).toBe("dark");
  });

  it("does nothing on a page without the toggle", () => {
    const matchMedia = vi.fn();
    initializeTheme({ toggle: null, matchMedia });
    expect(matchMedia).not.toHaveBeenCalled();
    expect(theme()).toBeUndefined();
  });
});
