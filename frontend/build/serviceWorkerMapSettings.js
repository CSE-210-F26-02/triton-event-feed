/**
 * Which map files the service worker may keep for offline use (#30), worked out from
 * frontend/.env when the worker is built or served.
 *
 * The map's library (Leaflet) and its tiles come from other sites, whose addresses are
 * deployment settings (src/config.js). sw.js is a classic script that cannot read them,
 * so build/serviceWorkerBuild.js writes the values computed here into its
 * `const MAP_TILE_URL_PATTERN = ...;` and `const MAP_LIBRARY_URLS = ...;` lines:
 *   - MAP_TILE_URL_PATTERN: a regular expression (as text) matching the tile server's
 *     URLs, built from the tile URL template ("" turns tile caching off);
 *   - MAP_LIBRARY_URLS: the exact Leaflet script and stylesheet URLs. Both are pinned to
 *     one version and checked by their integrity hash, so a cached copy never goes stale.
 * A missing or unusable setting turns that part of the map caching off (the app reports
 * bad config itself when it starts); it never fails the build.
 * @module serviceWorkerMapSettings
 */
import { ENV_KEYS, TILE_PLACEHOLDERS } from "../src/config.js";
import { parseHttpUrl } from "./mapResourceHintsBuild.js";

/**
 * @typedef {object} MapCachingSettings
 * @property {string} tileUrlPattern - regular expression source matching a tile URL, or
 *   "" when tiles are not cached
 * @property {string[]} libraryUrls - Leaflet's script and stylesheet URLs (may be empty)
 */

/** The settings that cache no map file at all. */
export const NO_MAP_CACHING = Object.freeze({
  tileUrlPattern: "",
  libraryUrls: Object.freeze([]),
});

/** The .env keys of the Leaflet files the worker may keep. */
const MAP_LIBRARY_ENV_KEYS = Object.freeze([
  ENV_KEYS.leafletJsUrl,
  ENV_KEYS.leafletCssUrl,
]);

/** A Leaflet placeholder in a tile URL template, e.g. {z}, {s} or {r}. */
const TILE_URL_PLACEHOLDER = /\{[^{}]*\}/g;

/**
 * What a placeholder may stand for in a tile URL: any text inside one part of the URL
 * (a subdomain letter, a zoom level, "@2x" or nothing for {r}), never a "/", "?" or "#".
 */
const TILE_URL_PLACEHOLDER_VALUE_PATTERN = "[^/?#]*";

/** Characters with a special meaning in a regular expression, escaped in the fixed text. */
const REGULAR_EXPRESSION_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\/]/g;

/** The start of an http(s) URL template, checked before anything else. */
const HTTP_URL_TEMPLATE_START = /^https?:\/\//i;

/**
 * Escape text so a regular expression matches it literally.
 * @param {string} text - e.g. "tile.openstreetmap.org"
 * @returns {string} - e.g. "tile\\.openstreetmap\\.org"
 */
export const escapeForRegularExpression = (text) =>
  text.replace(REGULAR_EXPRESSION_SPECIAL_CHARACTERS, "\\$&");

/**
 * The regular expression (as text) matching every tile URL of a tile URL template: the
 * template's fixed text literally, each placeholder as one part of a URL.
 * @param {unknown} tileUrlTemplate - e.g. "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
 * @returns {string} - e.g. "^https:\\/\\/tile\\.openstreetmap\\.org\\/[^/?#]*\\/…\\.png$",
 *   or "" when the template is not an http(s) URL with {z}, {x} and {y}
 */
export function tileUrlPatternSource(tileUrlTemplate) {
  if (typeof tileUrlTemplate !== "string") return "";
  const template = tileUrlTemplate.trim();
  const isUsableTemplate =
    HTTP_URL_TEMPLATE_START.test(template) &&
    TILE_PLACEHOLDERS.every((placeholder) => template.includes(placeholder));
  if (!isUsableTemplate) return "";
  const fixedParts = template
    .split(TILE_URL_PLACEHOLDER)
    .map(escapeForRegularExpression);
  return `^${fixedParts.join(TILE_URL_PLACEHOLDER_VALUE_PATTERN)}$`;
}

/**
 * The Leaflet script and stylesheet URLs, in the form the browser requests them.
 * @param {Record<string, unknown>|undefined} env - the build's environment
 * @returns {string[]} - each usable http(s) URL (a missing or invalid one is left out)
 */
export function mapLibraryUrls(env) {
  return MAP_LIBRARY_ENV_KEYS.map((envKey) => parseHttpUrl(env?.[envKey]))
    .filter(Boolean)
    .map((url) => url.href);
}

/**
 * Everything the service worker needs to know to keep map files for offline use.
 * @param {Record<string, unknown>|undefined} env - the build's environment (Vite's
 *   config.env, holding frontend/.env)
 * @returns {MapCachingSettings} - the tile URL pattern and the Leaflet file URLs
 */
export const mapCachingSettings = (env) => ({
  tileUrlPattern: tileUrlPatternSource(env?.[ENV_KEYS.mapTileUrl]),
  libraryUrls: mapLibraryUrls(env),
});
