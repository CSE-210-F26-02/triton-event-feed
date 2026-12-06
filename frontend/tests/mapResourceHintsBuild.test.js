import { describe, expect, it, vi } from "vitest";
import {
  MAP_ENV_KEYS,
  WIDE_LAYOUT_MEDIA_QUERY,
  mapResourceHintTags,
  mapResourceHintsPlugin,
  parseHttpUrl,
  tileServerOrigin,
} from "../build/mapResourceHintsBuild.js";
import { TILE_CROSS_ORIGIN_MODE } from "../src/views/map/leafletLoader.js";

const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ORIGIN = "https://tile.openstreetmap.org";
const JS_INTEGRITY = "sha384-dGVzdGxlYWZsZXRqcw==";
const CSS_INTEGRITY = "sha384-dGVzdGxlYWZsZXRjc3M=";
/** With no URLs at all, each missing URL is reported (not the hashes that go with them). */
const ABSENT_URL_KEYS = [
  MAP_ENV_KEYS.leafletScript,
  MAP_ENV_KEYS.leafletStylesheet,
  MAP_ENV_KEYS.tileUrl,
];
const FULL_ENV = {
  [MAP_ENV_KEYS.leafletScript]: LEAFLET_JS,
  [MAP_ENV_KEYS.leafletStylesheet]: LEAFLET_CSS,
  [MAP_ENV_KEYS.leafletScriptIntegrity]: JS_INTEGRITY,
  [MAP_ENV_KEYS.leafletStylesheetIntegrity]: CSS_INTEGRITY,
  [MAP_ENV_KEYS.tileUrl]: TILE_URL,
};
const NOT_HTTP_URLS = [
  undefined,
  null,
  42,
  "",
  "   ",
  "/leaflet.js",
  "not a url",
  "javascript:alert(1)",
  "data:text/javascript,alert(1)",
];

describe("parseHttpUrl", () => {
  it("parses absolute http(s) URLs, trimming spaces", () => {
    expect(parseHttpUrl(` ${LEAFLET_JS} `)?.href).toBe(LEAFLET_JS);
    expect(parseHttpUrl("http://localhost:5173/x.js")?.origin).toBe(
      "http://localhost:5173",
    );
  });

  it("returns null for anything else", () => {
    for (const value of NOT_HTTP_URLS)
      expect(parseHttpUrl(value), String(value)).toBeNull();
  });
});

describe("tileServerOrigin", () => {
  it("is the origin of a template whose placeholders are in the path", () => {
    expect(tileServerOrigin(TILE_URL)).toBe(TILE_ORIGIN);
    expect(
      tileServerOrigin("https://tiles.example.org:8443/{z}/{x}/{y}@2x.webp"),
    ).toBe("https://tiles.example.org:8443");
  });

  it("is null when the host itself is a placeholder, or the URL is invalid", () => {
    expect(
      tileServerOrigin("https://{s}.tile.example.org/{z}/{x}/{y}.png"),
    ).toBeNull();
    for (const value of NOT_HTTP_URLS)
      expect(tileServerOrigin(value), String(value)).toBeNull();
  });
});

describe("mapResourceHintTags", () => {
  it("preloads Leaflet the way the map view loads it, and preconnects to the tiles", () => {
    const { tags, skippedKeys } = mapResourceHintTags(FULL_ENV);
    expect(skippedKeys).toEqual([]);
    const media = WIDE_LAYOUT_MEDIA_QUERY; // phones load the map only when scrolled to
    expect(tags.map((tag) => tag.attrs)).toEqual([
      // Same integrity and CORS mode as the map view's tags, so the preload is reused;
      // tiles are anonymous CORS images (so the service worker can keep them offline),
      // so their preconnect is anonymous too.
      {
        rel: "preload",
        as: "script",
        href: LEAFLET_JS,
        integrity: JS_INTEGRITY,
        crossorigin: "anonymous",
        media,
      },
      {
        rel: "preload",
        as: "style",
        href: LEAFLET_CSS,
        integrity: CSS_INTEGRITY,
        crossorigin: "anonymous",
        media,
      },
      {
        rel: "preconnect",
        href: TILE_ORIGIN,
        crossorigin: TILE_CROSS_ORIGIN_MODE,
        media,
      },
    ]);
    for (const tag of tags) {
      expect(tag.tag).toBe("link");
      expect(tag.injectTo).toBe("head");
    }
  });

  it("skips each missing or invalid URL and names its key", () => {
    const { tags, skippedKeys } = mapResourceHintTags({
      ...FULL_ENV,
      [MAP_ENV_KEYS.leafletStylesheet]: "javascript:alert(1)",
      [MAP_ENV_KEYS.tileUrl]: "https://{s}.tile.example.org/{z}/{x}/{y}.png",
    });
    expect(tags.map((tag) => tag.attrs.href)).toEqual([LEAFLET_JS]);
    expect(skippedKeys).toEqual([
      MAP_ENV_KEYS.leafletStylesheet,
      MAP_ENV_KEYS.tileUrl,
    ]);
  });

  it("skips a Leaflet preload without a valid integrity hash (it would be wasted)", () => {
    const { tags, skippedKeys } = mapResourceHintTags({
      ...FULL_ENV,
      [MAP_ENV_KEYS.leafletScriptIntegrity]: "not-a-hash",
      [MAP_ENV_KEYS.leafletStylesheetIntegrity]: undefined,
    });
    expect(tags.map((tag) => tag.attrs.rel)).toEqual(["preconnect"]);
    expect(skippedKeys).toEqual([
      MAP_ENV_KEYS.leafletScriptIntegrity,
      MAP_ENV_KEYS.leafletStylesheetIntegrity,
    ]);
  });

  it("returns no tags for an absent environment", () => {
    for (const env of [undefined, null, {}]) {
      const { tags, skippedKeys } = mapResourceHintTags(env);
      expect(tags).toEqual([]);
      expect(skippedKeys).toEqual(ABSENT_URL_KEYS);
    }
  });
});

describe("mapResourceHintsPlugin", () => {
  it("only runs for builds, and returns the tags for index.html", () => {
    const plugin = mapResourceHintsPlugin();
    expect(plugin.apply).toBe("build");
    plugin.configResolved({ env: FULL_ENV, logger: { warn: vi.fn() } });
    expect(plugin.transformIndexHtml()).toHaveLength(3);
  });

  it("warns once per skipped URL", () => {
    const plugin = mapResourceHintsPlugin();
    const warn = vi.fn();
    plugin.configResolved({ env: {}, logger: { warn } });
    expect(plugin.transformIndexHtml()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(ABSENT_URL_KEYS.length);
    expect(warn.mock.calls[0][0]).toContain(MAP_ENV_KEYS.leafletScript);
  });
});
