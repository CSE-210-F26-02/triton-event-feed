import { describe, expect, it, vi } from "vitest";
import {
  MAP_ENV_KEYS,
  WIDE_LAYOUT_MEDIA_QUERY,
  mapResourceHintTags,
  mapResourceHintsPlugin,
  parseHttpUrl,
  tileServerOrigin,
} from "../build/mapResourceHintsBuild.js";

const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ORIGIN = "https://tile.openstreetmap.org";
const FULL_ENV = {
  [MAP_ENV_KEYS.leafletScript]: LEAFLET_JS,
  [MAP_ENV_KEYS.leafletStylesheet]: LEAFLET_CSS,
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
  it("preloads Leaflet and preconnects to the tile server, without crossorigin", () => {
    const { tags, skippedKeys } = mapResourceHintTags(FULL_ENV);
    expect(skippedKeys).toEqual([]);
    const media = WIDE_LAYOUT_MEDIA_QUERY; // phones load the map only when scrolled to
    expect(tags.map((tag) => tag.attrs)).toEqual([
      { rel: "preload", as: "script", href: LEAFLET_JS, media },
      { rel: "preload", as: "style", href: LEAFLET_CSS, media },
      { rel: "preconnect", href: TILE_ORIGIN, media },
    ]);
    for (const tag of tags) {
      expect(tag.tag).toBe("link");
      expect(tag.injectTo).toBe("head");
    }
  });

  it("skips each missing or invalid URL and names its key", () => {
    const { tags, skippedKeys } = mapResourceHintTags({
      [MAP_ENV_KEYS.leafletScript]: LEAFLET_JS,
      [MAP_ENV_KEYS.leafletStylesheet]: "javascript:alert(1)",
      [MAP_ENV_KEYS.tileUrl]: "https://{s}.tile.example.org/{z}/{x}/{y}.png",
    });
    expect(tags.map((tag) => tag.attrs.href)).toEqual([LEAFLET_JS]);
    expect(skippedKeys).toEqual([
      MAP_ENV_KEYS.leafletStylesheet,
      MAP_ENV_KEYS.tileUrl,
    ]);
  });

  it("returns no tags for an absent environment", () => {
    for (const env of [undefined, null, {}]) {
      const { tags, skippedKeys } = mapResourceHintTags(env);
      expect(tags).toEqual([]);
      expect(skippedKeys).toEqual(Object.values(MAP_ENV_KEYS));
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
    expect(warn).toHaveBeenCalledTimes(Object.keys(MAP_ENV_KEYS).length);
    expect(warn.mock.calls[0][0]).toContain(MAP_ENV_KEYS.leafletScript);
  });
});
