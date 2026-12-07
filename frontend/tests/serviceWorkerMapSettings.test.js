/**
 * build/serviceWorkerMapSettings.js: which map files the service worker may keep for
 * offline use (#30), worked out from frontend/.env.
 */
import { describe, expect, it } from "vitest";
import {
  NO_MAP_CACHING,
  escapeForRegularExpression,
  mapCachingSettings,
  mapLibraryUrls,
  tileUrlPatternSource,
} from "../build/serviceWorkerMapSettings.js";

const OPENSTREETMAP_TEMPLATE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";

/**
 * Whether a template's pattern matches a URL.
 * @param {string} template - a tile URL template
 * @param {string} url - a requested URL
 * @returns {boolean} - true when the worker would treat the URL as a tile
 */
const matches = (template, url) =>
  new RegExp(tileUrlPatternSource(template)).test(url);

describe("escapeForRegularExpression", () => {
  it("escapes every special character, so the text matches literally", () => {
    const text = "a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o/p";
    expect(new RegExp(`^${escapeForRegularExpression(text)}$`).test(text)).toBe(
      true,
    );
    expect(escapeForRegularExpression("tile.example")).toBe("tile\\.example");
  });
});

describe("tileUrlPatternSource", () => {
  it("matches the tiles of the template, at any zoom and position", () => {
    expect(
      matches(
        OPENSTREETMAP_TEMPLATE,
        "https://tile.openstreetmap.org/15/5657/13181.png",
      ),
    ).toBe(true);
    expect(
      matches(
        OPENSTREETMAP_TEMPLATE,
        "https://tile.openstreetmap.org/0/0/0.png",
      ),
    ).toBe(true);
  });

  it.each([
    ["another server", "https://tile.example.org/15/5657/13181.png"],
    ["another file type", "https://tile.openstreetmap.org/15/5657/13181.jpg"],
    ["a deeper path", "https://tile.openstreetmap.org/15/5657/x/13181.png"],
    ["a lookalike host", "https://tileXopenstreetmap.org/15/5657/13181.png"],
    ["a suffix", "https://tile.openstreetmap.org/15/5657/13181.png.evil"],
  ])("does not match %s", (_label, url) => {
    expect(matches(OPENSTREETMAP_TEMPLATE, url)).toBe(false);
  });

  it("matches a subdomain placeholder, a retina suffix and a fixed query", () => {
    const template = "https://{s}.tiles.example/{z}/{x}/{y}{r}.png?key=abc";
    expect(
      matches(template, "https://b.tiles.example/3/1/2@2x.png?key=abc"),
    ).toBe(true);
    expect(matches(template, "https://a.tiles.example/3/1/2.png?key=abc")).toBe(
      true,
    );
    expect(
      matches(template, "https://a.tiles.example/3/1/2.png?key=other"),
    ).toBe(false);
  });

  it("ignores spaces around the template", () => {
    expect(tileUrlPatternSource(`  ${OPENSTREETMAP_TEMPLATE} `)).toBe(
      tileUrlPatternSource(OPENSTREETMAP_TEMPLATE),
    );
  });

  it.each([
    ["missing", undefined],
    ["not text", 42],
    ["empty", ""],
    ["not http(s)", "ftp://tiles.example/{z}/{x}/{y}.png"],
    ["without {z}", "https://tiles.example/{x}/{y}.png"],
    ["without {y}", "https://tiles.example/{z}/{x}.png"],
  ])("turns tile caching off for a %s template", (_label, template) => {
    expect(tileUrlPatternSource(template)).toBe("");
  });
});

describe("mapLibraryUrls", () => {
  it("lists Leaflet's script and stylesheet", () => {
    expect(
      mapLibraryUrls({
        VITE_LEAFLET_JS_URL: LEAFLET_JS,
        VITE_LEAFLET_CSS_URL: ` ${LEAFLET_CSS} `,
      }),
    ).toEqual([LEAFLET_JS, LEAFLET_CSS]);
  });

  it("leaves out missing and non-http(s) URLs", () => {
    expect(
      mapLibraryUrls({
        VITE_LEAFLET_JS_URL: "javascript:alert(1)",
        VITE_LEAFLET_CSS_URL: LEAFLET_CSS,
      }),
    ).toEqual([LEAFLET_CSS]);
    expect(mapLibraryUrls({})).toEqual([]);
    expect(mapLibraryUrls(undefined)).toEqual([]);
  });
});

describe("mapCachingSettings", () => {
  it("combines the tile pattern and the library URLs", () => {
    expect(
      mapCachingSettings({
        VITE_MAP_TILE_URL: OPENSTREETMAP_TEMPLATE,
        VITE_LEAFLET_JS_URL: LEAFLET_JS,
        VITE_LEAFLET_CSS_URL: LEAFLET_CSS,
      }),
    ).toEqual({
      tileUrlPattern: tileUrlPatternSource(OPENSTREETMAP_TEMPLATE),
      libraryUrls: [LEAFLET_JS, LEAFLET_CSS],
    });
  });

  it("caches nothing without settings", () => {
    expect(mapCachingSettings(undefined)).toEqual({
      ...NO_MAP_CACHING,
      libraryUrls: [],
    });
  });
});
