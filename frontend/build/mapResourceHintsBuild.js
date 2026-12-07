/**
 * Build-time resource hints for the map: its library (Leaflet) and its tile server.
 *
 * The map view adds Leaflet's <script> and stylesheet, and Leaflet then requests the
 * map tiles, only once the app's own bundle has downloaded and run (all URLs come from
 * frontend/.env, see src/config.js). Until then the browser does not know about them:
 * a chain of downloads in a row (Lighthouse's "Network dependency tree"). This Vite
 * plugin adds to the built index.html:
 *   - <link rel="preload"> for Leaflet's script and stylesheet, so both download in
 *     parallel with the bundle (the map view still adds the real tags; the browser
 *     reuses the preloaded copies), and
 *   - <link rel="preconnect"> to the tile server, so its connection (DNS, TCP, TLS) is
 *     ready when the first tile is requested.
 * Every hint applies only to the wide layout (WIDE_LAYOUT_MEDIA_QUERY), where the map
 * is on screen from the start. On phones the map sits below the list and loads only
 * once scrolled to (createMapView), so fetching it early would waste their data.
 * @module mapResourceHintsBuild
 */
import {
  INTEGRITY_CROSS_ORIGIN_MODE,
  isSubresourceIntegrity,
} from "../src/subresourceIntegrity.js";
import { ENV_KEYS } from "../src/config.js";
import { TILE_CROSS_ORIGIN_MODE } from "../src/views/map/leafletLoader.js";

/** The .env keys this plugin reads: taken from src/config.js, never retyped. */
export const MAP_ENV_KEYS = Object.freeze({
  leafletScript: ENV_KEYS.leafletJsUrl,
  leafletStylesheet: ENV_KEYS.leafletCssUrl,
  leafletScriptIntegrity: ENV_KEYS.leafletJsIntegrity,
  leafletStylesheetIntegrity: ENV_KEYS.leafletCssIntegrity,
  tileUrl: ENV_KEYS.mapTileUrl,
});

/** URL schemes a resource hint may point at. */
const ALLOWED_PROTOCOLS = Object.freeze(["http:", "https:"]);

/** Marks a placeholder in a tile URL template, e.g. {z} or {s}. */
const TEMPLATE_PLACEHOLDER_START = "{";

/**
 * The preload "as" type of each Leaflet file, and its integrity hash. The map view
 * loads both with that hash and crossorigin="anonymous" (src/views/map/leafletLoader.js); a
 * preload is only reused when it asks for the file the same way, so it carries both.
 */
const LEAFLET_PRELOADS = Object.freeze([
  {
    envKey: MAP_ENV_KEYS.leafletScript,
    integrityKey: MAP_ENV_KEYS.leafletScriptIntegrity,
    as: "script",
  },
  {
    envKey: MAP_ENV_KEYS.leafletStylesheet,
    integrityKey: MAP_ENV_KEYS.leafletStylesheetIntegrity,
    as: "style",
  },
]);

/** Where Vite adds the tags: the end of <head>, after the page's own files. */
const INJECT_INTO = "head";

/**
 * The screens with the side-by-side layout, where the map shows at once. Mirrors the
 * phone breakpoint of styles.css ("@media (max-width: 47.99rem)").
 */
export const WIDE_LAYOUT_MEDIA_QUERY = "(min-width: 48rem)";

/**
 * Parse an absolute http(s) URL.
 * @param {unknown} value - the value read from the environment
 * @returns {URL|null} - the parsed URL, or null when it is not an http(s) URL
 */
export function parseHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return ALLOWED_PROTOCOLS.includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/**
 * The origin of a tile URL template, when it names one fixed server.
 * Placeholders in the path ({z}/{x}/{y}) are fine; a placeholder in the host (e.g.
 * {s}.tile.example.org, one of several servers) has no single origin to connect to.
 * @param {unknown} tileUrlTemplate - e.g. "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
 * @returns {string|null} - e.g. "https://tile.openstreetmap.org", or null
 */
export function tileServerOrigin(tileUrlTemplate) {
  const url = parseHttpUrl(tileUrlTemplate);
  const hostHasPlaceholder = url
    ? decodeURIComponent(url.hostname).includes(TEMPLATE_PLACEHOLDER_START)
    : true;
  return hostHasPlaceholder ? null : url.origin;
}

/**
 * Build the preload tags for Leaflet's script and stylesheet.
 * @param {Record<string, unknown>} env - the build's environment
 * @returns {{tags: import("vite").HtmlTagDescriptor[], skippedKeys: string[]}} - the
 *   tags, and the .env keys left out because their value is not an http(s) URL
 */
function leafletPreloadTags(env) {
  const tags = [];
  const skippedKeys = [];
  for (const { envKey, integrityKey, as } of LEAFLET_PRELOADS) {
    const url = parseHttpUrl(env?.[envKey]);
    const integrity = env?.[integrityKey];
    if (!url || !isSubresourceIntegrity(integrity)) {
      skippedKeys.push(url ? integrityKey : envKey);
      continue;
    }
    tags.push({
      tag: "link",
      attrs: {
        rel: "preload",
        as,
        href: url.href,
        integrity: integrity.trim(),
        crossorigin: INTEGRITY_CROSS_ORIGIN_MODE,
        media: WIDE_LAYOUT_MEDIA_QUERY,
      },
      injectTo: INJECT_INTO,
    });
  }
  return { tags, skippedKeys };
}

/**
 * Build every map resource hint: Leaflet preloads, then the tile server preconnect.
 * A missing or invalid URL is skipped (the app reports bad config itself at start).
 * @param {Record<string, unknown>} env - the build's environment (Vite's config.env)
 * @returns {{tags: import("vite").HtmlTagDescriptor[], skippedKeys: string[]}} - the
 *   tags for Vite to add to <head>, and the .env keys that were left out
 */
export function mapResourceHintTags(env) {
  const { tags, skippedKeys } = leafletPreloadTags(env);
  const tileOrigin = tileServerOrigin(env?.[MAP_ENV_KEYS.tileUrl]);
  if (tileOrigin)
    // crossorigin like the tiles themselves: Leaflet requests them as anonymous CORS
    // images (TILE_CROSS_ORIGIN_MODE), and a preconnect is only reused by requests of
    // the same kind.
    tags.push({
      tag: "link",
      attrs: {
        rel: "preconnect",
        href: tileOrigin,
        crossorigin: TILE_CROSS_ORIGIN_MODE,
        media: WIDE_LAYOUT_MEDIA_QUERY,
      },
      injectTo: INJECT_INTO,
    });
  else skippedKeys.push(MAP_ENV_KEYS.tileUrl);
  return { tags, skippedKeys };
}

/**
 * Vite plugin that adds the map's resource hints to the built index.html.
 * Only runs for `vite build`; the dev server keeps index.html unchanged.
 * @returns {import("vite").Plugin} - the plugin
 */
export function mapResourceHintsPlugin() {
  let resolvedConfig = null;
  return {
    name: "triton-map-resource-hints",
    apply: "build",
    configResolved(config) {
      resolvedConfig = config;
    },
    transformIndexHtml() {
      const { tags, skippedKeys } = mapResourceHintTags(resolvedConfig?.env);
      for (const envKey of skippedKeys)
        resolvedConfig?.logger.warn(
          `Map resource hint skipped: ${envKey} is not a usable http(s) URL.`,
        );
      return tags;
    },
  };
}
