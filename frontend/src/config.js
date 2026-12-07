/**
 * Frontend configuration, read from Vite environment variables.
 *
 * Every deployment-specific value (API location, AT Protocol services, map tiles, the
 * default map view, ...) lives in frontend/.env, never in code. frontend/.env.example
 * lists every variable with a working value: copy it to frontend/.env and edit.
 *
 * IMPORTANT: Vite copies VITE_* variables into the JavaScript it serves, so anyone can
 * read them. This file is for configuration only. Never put secrets (API keys,
 * passwords, tokens) in frontend/.env; they belong on the backend.
 *
 * loadConfig() is pure: it takes the env object (import.meta.env in the app, a plain
 * object in tests), validates every variable, and reports all problems at once.
 * @module config
 */
import { LATITUDE_RANGE, LONGITUDE_RANGE } from "./coordinates.js";
import { isSubresourceIntegrity } from "./subresourceIntegrity.js";

/** Every variable the frontend reads, by config field. */
export const ENV_KEYS = Object.freeze({
  apiBaseUrl: "VITE_API_BASE_URL",
  plcDirectoryUrl: "VITE_ATPROTO_PLC_DIRECTORY_URL",
  handleResolverUrls: "VITE_ATPROTO_HANDLE_RESOLVER_URLS",
  leafletJsUrl: "VITE_LEAFLET_JS_URL",
  leafletCssUrl: "VITE_LEAFLET_CSS_URL",
  leafletJsIntegrity: "VITE_LEAFLET_JS_INTEGRITY",
  leafletCssIntegrity: "VITE_LEAFLET_CSS_INTEGRITY",
  mapTileUrl: "VITE_MAP_TILE_URL",
  mapTileAttribution: "VITE_MAP_TILE_ATTRIBUTION",
  mapMaxZoom: "VITE_MAP_MAX_ZOOM",
  mapCenterLat: "VITE_MAP_CENTER_LAT",
  mapCenterLng: "VITE_MAP_CENTER_LNG",
  mapDefaultZoom: "VITE_MAP_DEFAULT_ZOOM",
});

/**
 * Variables used only in `?mock` demo mode (stubs/mockPds.js). Kept separate from
 * ENV_KEYS so production builds never need them; loadMockConfig() reads them.
 */
export const MOCK_ENV_KEYS = Object.freeze({
  accessTokenPrefix: "VITE_MOCK_PDS_ACCESS_TOKEN_PREFIX",
  refreshTokenPrefix: "VITE_MOCK_PDS_REFRESH_TOKEN_PREFIX",
});

/** Characters allowed in a mock token prefix (safe in an Authorization header). */
const TOKEN_PREFIX_PATTERN = /^[A-Za-z0-9._~-]+$/;

/**
 * Placeholders a tile URL must contain (Leaflet fills them in per tile). Exported for the
 * service worker build (build/serviceWorkerMapSettings.js), which turns the tile URL into
 * the pattern of the tiles it may cache.
 */
export const TILE_PLACEHOLDERS = Object.freeze(["{z}", "{x}", "{y}"]);
/** Leaflet zoom levels accepted for the zoom variables. */
const ZOOM_RANGE = Object.freeze({ min: 0, max: 22 });
/**
 * One or more slashes at the end of a URL (removed, so paths can be appended). The
 * lookbehind starts the match only at the first slash of the run, so a long run of
 * slashes elsewhere is not rescanned from every slash (linear, not quadratic, time).
 */
const TRAILING_SLASHES_PATTERN = /(?<!\/)\/+$/;
/** Separator of the URLs in a list variable such as VITE_ATPROTO_HANDLE_RESOLVER_URLS. */
const URL_LIST_SEPARATOR = ",";
/** Leaflet's tile URL placeholders ({z}, {x}, {y}), matched to check the rest is a URL. */
const TILE_PLACEHOLDER_PATTERN = /\{[a-z]\}/g;
/** Stands in for each tile placeholder while the tile URL is checked. */
const TILE_PLACEHOLDER_SAMPLE_VALUE = "0";

/** Raised when variables are missing or invalid; `problems` has one entry per variable. */
export class ConfigError extends Error {
  /**
   * Create the error, its message listing every problem on its own line.
   * @param {string[]} problems - one entry per missing or invalid variable
   */
  constructor(problems) {
    super(
      `Invalid frontend configuration (see frontend/.env.example):\n  - ${problems.join("\n  - ")}`,
    );
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/**
 * @typedef {object} MapConfig
 * @property {string} leafletJs - URL of leaflet.js
 * @property {string} leafletCss - URL of leaflet.css
 * @property {string} leafletJsIntegrity - SRI hash of leaflet.js (the browser refuses a
 *   copy with other contents; see src/subresourceIntegrity.js)
 * @property {string} leafletCssIntegrity - SRI hash of leaflet.css
 * @property {string} tileUrl - tile URL template with {z}/{x}/{y}
 * @property {string} attribution - HTML credit required by the tile provider
 * @property {number} maxZoom - the closest zoom level the map allows
 * @property {[number, number]} center - default [lat, lng]
 * @property {number} zoom - default zoom
 */

/**
 * @typedef {object} AppConfig
 * @property {string} apiBaseUrl - AppView origin/prefix; "" means same origin
 * @property {{plcBase: string, resolverBases: string[]}} atproto - AT Protocol lookup
 *   services: the PLC directory (lists did:plc account ids) and the handle resolvers
 *   (turn a username into an account id)
 * @property {MapConfig} map - the map's settings
 */

/**
 * @typedef {object} ConfigReader
 * @property {string[]} problems - every problem found so far, one per variable
 * @property {(name: string) => (string|null)} required - reads a variable that must be
 *   set: its trimmed value, or null (recording the problem) when absent or blank
 * @property {(name: string, message: string, value: unknown) => null} fail - records
 *   that a variable is invalid, and returns null in its place
 */

/**
 * Create a reader that collects problems while reading variables from one env object.
 * @param {Record<string, unknown>} env - the variables (untrusted until checked)
 * @returns {ConfigReader} - reads variables and keeps every problem found
 */
function createReader(env) {
  const problems = [];

  /**
   * Read a variable that must be set.
   * @param {string} name - the variable to read
   * @returns {string|null} - its trimmed value, or null (recording "is required") when
   *   absent or blank
   */
  function required(name) {
    const value = env?.[name];
    if (typeof value !== "string" || value.trim() === "") {
      problems.push(`${name} is required`);
      return null;
    }
    return value.trim();
  }

  /**
   * Record that a variable is invalid.
   * @param {string} name - the variable
   * @param {string} message - what it must be, e.g. "must be an http(s) URL"
   * @param {unknown} value - the value it had
   * @returns {null} - always null, so callers can `return reader.fail(...)`
   */
  function fail(name, message, value) {
    problems.push(`${name} ${message}, got ${JSON.stringify(value)}`);
    return null;
  }

  return { problems, required, fail };
}

/**
 * True for an absolute http(s) URL.
 * @param {string} value - the text to check
 * @returns {boolean} - true when it parses as an http: or https: URL
 */
function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Read a required absolute http(s) URL.
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @returns {string|null} - the URL without a trailing slash, or null when missing or
 *   invalid
 */
function readHttpUrl(reader, name) {
  const value = reader.required(name);
  if (value === null) return null;
  if (!isHttpUrl(value))
    return reader.fail(name, "must be an http(s) URL", value);
  return value.replace(TRAILING_SLASHES_PATTERN, "");
}

/**
 * A required Subresource Integrity value, e.g. "sha384-..." (see subresourceIntegrity.js).
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @returns {string|null} - the value, or null when missing or malformed
 */
function readIntegrity(reader, name) {
  const value = reader.required(name);
  if (value === null) return null;
  if (!isSubresourceIntegrity(value))
    return reader.fail(
      name,
      'must be an SRI hash like "sha384-<base64>"',
      value,
    );
  return value;
}

/**
 * Read a required comma-separated list of http(s) URLs (at least one).
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @returns {string[]|null} - the URLs without trailing slashes, or null when missing or
 *   invalid
 */
function readHttpUrlList(reader, name) {
  const value = reader.required(name);
  if (value === null) return null;
  const urls = value
    .split(URL_LIST_SEPARATOR)
    .map((listEntry) => listEntry.trim())
    .filter(Boolean);
  if (!urls.length || !urls.every(isHttpUrl))
    return reader.fail(name, "must be comma-separated http(s) URLs", value);
  return urls.map((url) => url.replace(TRAILING_SLASHES_PATTERN, ""));
}

/**
 * Read the API base: empty (same origin), a path ("/api-prefix") or an http(s) URL.
 * It is the one variable allowed to be blank, but it must still be defined.
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @param {Record<string, unknown>} env - the variables (read directly, since blank is
 *   allowed)
 * @returns {string|null} - the base without a trailing slash, or null when invalid
 */
function readApiBase(reader, name, env) {
  const value = env?.[name];
  if (typeof value !== "string") return reader.fail(name, "must be set", value);
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.startsWith("/") || isHttpUrl(trimmed))
    return trimmed.replace(TRAILING_SLASHES_PATTERN, "");
  return reader.fail(name, 'must be "", a path or an http(s) URL', value);
}

/**
 * Read a required number within [min, max].
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @param {{min: number, max: number, integer?: boolean}} range - the allowed range;
 *   `integer` additionally requires a whole number
 * @returns {number|null} - the number, or null when missing or out of range
 */
function readNumber(reader, name, { min, max, integer = false }) {
  const value = reader.required(name);
  if (value === null) return null;
  const number = Number(value);
  const isWithinRange =
    Number.isFinite(number) &&
    number >= min &&
    number <= max &&
    (!integer || Number.isInteger(number));
  const kind = integer ? "a whole number" : "a number";
  return isWithinRange
    ? number
    : reader.fail(name, `must be ${kind} ${min}–${max}`, value);
}

/**
 * Read the tile URL template: an http(s) URL containing {z}, {x} and {y}.
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @returns {string|null} - the template, or null when missing or invalid
 */
function readTileUrl(reader, name) {
  const value = reader.required(name);
  if (value === null) return null;
  const hasPlaceholders = TILE_PLACEHOLDERS.every((placeholder) =>
    value.includes(placeholder),
  );
  const withoutPlaceholders = value.replace(
    TILE_PLACEHOLDER_PATTERN,
    TILE_PLACEHOLDER_SAMPLE_VALUE,
  );
  if (!hasPlaceholders || !isHttpUrl(withoutPlaceholders))
    return reader.fail(
      name,
      "must be an http(s) URL with {z}, {x}, {y}",
      value,
    );
  return value;
}

/**
 * Read the map settings.
 * @param {ConfigReader} reader - collects problems
 * @returns {MapConfig} - the settings (fields are null where a variable was invalid;
 *   the caller then throws)
 */
function readMapConfig(reader) {
  const zoom = { ...ZOOM_RANGE, integer: true };
  return {
    leafletJs: readHttpUrl(reader, ENV_KEYS.leafletJsUrl),
    leafletCss: readHttpUrl(reader, ENV_KEYS.leafletCssUrl),
    leafletJsIntegrity: readIntegrity(reader, ENV_KEYS.leafletJsIntegrity),
    leafletCssIntegrity: readIntegrity(reader, ENV_KEYS.leafletCssIntegrity),
    tileUrl: readTileUrl(reader, ENV_KEYS.mapTileUrl),
    attribution: reader.required(ENV_KEYS.mapTileAttribution),
    maxZoom: readNumber(reader, ENV_KEYS.mapMaxZoom, zoom),
    center: [
      readNumber(reader, ENV_KEYS.mapCenterLat, LATITUDE_RANGE),
      readNumber(reader, ENV_KEYS.mapCenterLng, LONGITUDE_RANGE),
    ],
    zoom: readNumber(reader, ENV_KEYS.mapDefaultZoom, zoom),
  };
}

/**
 * Read and validate the whole frontend configuration.
 * @param {Record<string, unknown>} env - usually import.meta.env
 * @returns {AppConfig} - the configuration, frozen
 * @throws {ConfigError} listing every missing or invalid variable
 */
export function loadConfig(env) {
  const reader = createReader(env);
  const config = {
    apiBaseUrl: readApiBase(reader, ENV_KEYS.apiBaseUrl, env),
    atproto: {
      plcBase: readHttpUrl(reader, ENV_KEYS.plcDirectoryUrl),
      resolverBases: readHttpUrlList(reader, ENV_KEYS.handleResolverUrls),
    },
    map: readMapConfig(reader),
  };
  if (reader.problems.length) throw new ConfigError(reader.problems);
  return deepFreeze(config);
}

/**
 * @typedef {object} MockConfig
 * @property {{accessTokenPrefix: string, refreshTokenPrefix: string}} tokenPrefixes -
 *   fake token prefixes for the mock PDS; each token is the prefix followed by the
 *   user's DID
 */

/**
 * Read a mock token prefix: required, header-safe characters only.
 * @param {ConfigReader} reader - collects problems
 * @param {string} name - the variable to read
 * @returns {string|null} - the prefix, or null when missing or invalid
 */
function readTokenPrefix(reader, name) {
  const value = reader.required(name);
  if (value === null) return null;
  if (!TOKEN_PREFIX_PATTERN.test(value))
    return reader.fail(
      name,
      "may only contain letters, digits and ._~-",
      value,
    );
  return value;
}

/**
 * Read and validate the `?mock` demo-mode configuration. Only called in mock mode.
 * @param {Record<string, unknown>} env - usually import.meta.env
 * @returns {MockConfig} - the configuration, frozen
 * @throws {ConfigError} listing every missing or invalid variable
 */
export function loadMockConfig(env) {
  const reader = createReader(env);
  const tokenPrefixes = {
    accessTokenPrefix: readTokenPrefix(reader, MOCK_ENV_KEYS.accessTokenPrefix),
    refreshTokenPrefix: readTokenPrefix(
      reader,
      MOCK_ENV_KEYS.refreshTokenPrefix,
    ),
  };
  // Equal prefixes would let a refresh token pass as an access token.
  if (
    tokenPrefixes.accessTokenPrefix &&
    tokenPrefixes.accessTokenPrefix === tokenPrefixes.refreshTokenPrefix
  )
    reader.problems.push(
      `${MOCK_ENV_KEYS.refreshTokenPrefix} must differ from ${MOCK_ENV_KEYS.accessTokenPrefix}`,
    );
  if (reader.problems.length) throw new ConfigError(reader.problems);
  return deepFreeze({ tokenPrefixes });
}

/**
 * Freeze an object and everything inside it.
 * @template T
 * @param {T} value - the value to freeze (anything that is not an object is returned)
 * @returns {T} - the same value, now frozen all the way down
 */
function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const nestedValue of Object.values(value)) deepFreeze(nestedValue);
    Object.freeze(value);
  }
  return value;
}
