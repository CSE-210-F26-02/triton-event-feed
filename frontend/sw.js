/* Triton Event Feed service worker (classic script).
 * - Pages (navigations): network-first, so a new deploy shows up on the next load;
 *   the cached page is the offline fallback.
 * - Other app files: cache-first (built files have content-hashed names, so a
 *   cached copy is never out of date); local previews always fetch current files.
 * - GET /api/*: network-first, falling back to the cached copy (marked with the
 *   STALE_RESPONSE_HEADER_NAME header).
 * - Map tiles (#30): network-first, keeping the last MAP_TILE_CACHE_MAX_ENTRIES tiles
 *   viewed for offline use (see networkFirstMapTile for the tile server's policy).
 * - The map library (Leaflet's pinned script and stylesheet): cache-first.
 * - Never cached: non-GET requests, requests carrying an Authorization header, the
 *   SSE notification stream, and every other site's files.
 *
 * build/serviceWorkerBuild.js serves this file (build and dev server) with VERSION,
 * SHELL, STALE_RESPONSE_HEADER_* and MAP_* replaced: VERSION is a per-build hash ("dev"
 * on the dev server), so each deploy gets fresh caches and deletes the old ones; SHELL
 * lists every built file (the source files on the dev server); the header comes from
 * src/serviceWorkerContract.js, shared with api.js; MAP_TILE_URL_PATTERN and
 * MAP_LIBRARY_URLS come from frontend/.env (build/serviceWorkerMapSettings.js). The
 * values below are defaults, which cache no map file.
 *
 * Hand-written rather than vite-plugin-pwa (Workbox): ignoreVary/ignoreSearch shell
 * matching, per-build API cache deletion, the localhost rule and the stale header would
 * all need custom Workbox code, and its runtime alone is ~3x this file's size.
 */
const VERSION = "dev";
const SHELL = ["./", "./index.html"];
const STALE_RESPONSE_HEADER_NAME = "x-cm-stale";
const STALE_RESPONSE_HEADER_VALUE = "1";
const MAP_TILE_URL_PATTERN = "";
const MAP_LIBRARY_URLS = [];

/**
 * Prefix of every cache this worker owns, so activation deletes only its own old caches.
 * "cm" is the app's original short name (Community Map); changing it would orphan the
 * caches browsers already hold.
 */
const CACHE_NAME_PREFIX = "cm-";
const SHELL_CACHE = `${CACHE_NAME_PREFIX}shell-${VERSION}`;
const API_CACHE = `${CACHE_NAME_PREFIX}api-${VERSION}`;
/**
 * The map tiles viewed, for offline use. Not tied to VERSION: tiles do not change with
 * a deploy, so the cache is kept across them (deleteOldCaches leaves it).
 */
const MAP_TILE_CACHE = `${CACHE_NAME_PREFIX}map-tiles`;

/**
 * Most map tiles kept; the ones saved longest ago are deleted first. A tile is about
 * 10-40 kB, so this stays near 10 MB: the campus at the zoom levels a student uses.
 */
const MAP_TILE_CACHE_MAX_ENTRIES = 300;
/** The Cache-Control directive by which a tile server forbids keeping a copy. */
const NO_STORE_DIRECTIVE = /(^|,)\s*no-store\s*(,|$)/i;
/**
 * The type of a cross-origin answer the worker cannot read. Never cached: its status
 * is unknown, and browsers count each one as megabytes of storage.
 */
const OPAQUE_RESPONSE_TYPE = "opaque";
/** MAP_TILE_URL_PATTERN, compiled once (null: tiles are not cached). */
const mapTileUrlPattern = compileMapTileUrlPattern(MAP_TILE_URL_PATTERN);

/** The header that carries a login or service auth token. */
const AUTHORIZATION_HEADER = "authorization";
/** Only GET requests are cached; writes always go straight to the network. */
const CACHEABLE_METHOD = "GET";
/** Path segment of the backend's API (served from the same origin as the app). */
const API_PATH_SEGMENT = "/api/";
/** The live notification stream (server-sent events), which is never cached. */
const NOTIFICATION_STREAM_PATH_SUFFIX = "/api/notifications/stream";
const EVENT_STREAM_CONTENT_TYPE = "text/event-stream";
/** Host names of a local preview (dev server or e2e run), which never serve stale files. */
const LOCAL_HOST_NAMES = Object.freeze(["localhost", "127.0.0.1", "[::1]"]);
/** The request mode of a page load. */
const NAVIGATION_REQUEST_MODE = "navigate";
/** The cached page used when a navigation finds no cached copy of its own. */
const SHELL_PAGE_URL = "./";

/**
 * How cached app-shell files are looked up. `ignoreSearch` lets "/?mock" find "/".
 * `ignoreVary` is needed because the backend's CORS middleware answers with
 * "Vary: Origin" while the page loads its bundle with a `crossorigin` <script> (which
 * sends an Origin header) and the precache stored it without one: honouring Vary would
 * miss the cached bundle offline, leaving the app stuck on "Loading events…". Shell
 * files are versioned per build, so ignoring Vary can never serve a wrong copy.
 */
const SHELL_MATCH_OPTIONS = Object.freeze({
  ignoreSearch: true,
  ignoreVary: true,
});

/**
 * Save the app shell, then take over from the previous version without waiting for
 * its pages to close.
 * @returns {Promise<void>} - settles once installed
 */
async function installShell() {
  const cache = await caches.open(SHELL_CACHE);
  await cache.addAll(SHELL);
  await self.skipWaiting();
}

/**
 * Drop the previous versions' caches, then control the pages already open.
 * @returns {Promise<void>} - settles once activated
 */
async function activateThisVersion() {
  await deleteOldCaches();
  await self.clients.claim();
}

self.addEventListener("install", (event) => {
  event.waitUntil(installShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activateThisVersion());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (isLeftToBrowser(request, url)) return;
  event.respondWith(respondTo(request, url));
});

/**
 * Delete this worker's caches from earlier builds (other sites' caches are kept).
 * @returns {Promise<boolean[]>} - resolves once every old cache is deleted
 */
async function deleteOldCaches() {
  const currentCacheNames = new Set([SHELL_CACHE, API_CACHE, MAP_TILE_CACHE]);
  const cacheNames = await caches.keys();
  return Promise.all(
    cacheNames
      .filter(
        (cacheName) =>
          cacheName.startsWith(CACHE_NAME_PREFIX) &&
          !currentCacheNames.has(cacheName),
      )
      .map((cacheName) => caches.delete(cacheName)),
  );
}

/**
 * Compile the injected tile URL pattern. A broken pattern turns tile caching off
 * instead of breaking the whole worker.
 * @param {string} patternSource - MAP_TILE_URL_PATTERN ("" when tiles are not cached)
 * @returns {RegExp|null} - the pattern, or null when tiles are not cached
 */
function compileMapTileUrlPattern(patternSource) {
  if (!patternSource) return null;
  try {
    return new RegExp(patternSource);
  } catch (error) {
    console.warn("Map tiles will not be cached offline:", error);
    return null;
  }
}

/**
 * Whether a request is for one of the map's tiles (MAP_TILE_URL_PATTERN).
 * @param {URL} url - the request's parsed URL
 * @returns {boolean} - true for a tile of the configured tile server
 */
const isMapTile = (url) => Boolean(mapTileUrlPattern?.test(url.href));

/**
 * Whether the browser should handle a request on its own, uncached: writes, requests
 * that prove who the user is, other origins (except the map's tiles and library) and
 * the live stream. Requests with an Authorization header (e.g. GET /api/notifications
 * with its service auth token) are never cached: Cache Storage keeps the request with
 * the response, and any script on the page can read it.
 * @param {Request} request - the intercepted request
 * @param {URL} url - its parsed URL
 * @returns {boolean} - true when the worker must not answer it
 */
function isLeftToBrowser(request, url) {
  if (request.method !== CACHEABLE_METHOD) return true;
  if (request.headers.has(AUTHORIZATION_HEADER)) return true;
  if (url.origin !== self.location.origin)
    return !isMapTile(url) && !MAP_LIBRARY_URLS.includes(url.href);
  return isNotificationStream(request, url);
}

/**
 * Whether a request opens the live notification stream (server-sent events).
 * @param {Request} request - the intercepted request
 * @param {URL} url - its parsed URL
 * @returns {boolean} - true for the stream's path or an event-stream Accept header
 */
function isNotificationStream(request, url) {
  if (!url.pathname.includes(API_PATH_SEGMENT)) return false;
  const acceptHeader = request.headers.get("accept") || "";
  return (
    url.pathname.endsWith(NOTIFICATION_STREAM_PATH_SUFFIX) ||
    acceptHeader.includes(EVENT_STREAM_CONTENT_TYPE)
  );
}

/**
 * Answer a same-origin GET with the strategy for its kind (see the header).
 * @param {Request} request - the intercepted request
 * @param {URL} url - its parsed URL
 * @returns {Promise<Response>} - the response to give the page
 */
function respondTo(request, url) {
  if (isMapTile(url)) return networkFirstMapTile(request);
  // The only other origin answered here: the map library, pinned to one version.
  if (url.origin !== self.location.origin) return cacheFirst(request);
  if (url.pathname.includes(API_PATH_SEGMENT)) return networkFirst(request);
  if (LOCAL_HOST_NAMES.includes(url.hostname))
    return fetch(request, { cache: "no-store" }).catch(() =>
      cacheFirst(request),
    );
  if (request.mode === NAVIGATION_REQUEST_MODE)
    return networkFirstPage(request);
  return cacheFirst(request);
}

/**
 * Fetch the page from the network (keeping a copy), or serve the cached page offline.
 * @param {Request} request - a navigation request
 * @returns {Promise<Response>} - the fresh page, else the cached shell
 */
async function networkFirstPage(request) {
  try {
    const response = await fetch(request);
    if (response.ok)
      void putInCacheBestEffort(SHELL_CACHE, request, response.clone());
    return response;
  } catch (error) {
    const cachedResponse =
      (await caches.match(request, SHELL_MATCH_OPTIONS)) ||
      (await caches.match(SHELL_PAGE_URL));
    if (!cachedResponse) throw error;
    return cachedResponse;
  }
}

/**
 * Fetch an API response from the network (keeping a copy), or serve the cached copy
 * marked as stale when offline.
 * @param {Request} request - a same-origin /api/ request
 * @returns {Promise<Response>} - the network answer, else the last cached one
 */
async function networkFirst(request) {
  const cache = await caches.open(API_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok)
      void putInCacheBestEffort(API_CACHE, request, response.clone());
    return response;
  } catch (error) {
    const cachedResponse = await cache.match(request);
    if (!cachedResponse) throw error; // let the page's own cache fallback handle it
    return markedStale(cachedResponse);
  }
}

/**
 * A copy of a cached API response carrying the stale header, so the page can tell
 * the user the list may be out of date.
 * @param {Response} cachedResponse - the response from the API cache
 * @returns {Promise<Response>} - the same status and body, plus the stale header
 */
async function markedStale(cachedResponse) {
  const headers = new Headers(cachedResponse.headers);
  headers.set(STALE_RESPONSE_HEADER_NAME, STALE_RESPONSE_HEADER_VALUE);
  return new Response(await cachedResponse.blob(), {
    status: cachedResponse.status,
    statusText: cachedResponse.statusText,
    headers,
  });
}

/**
 * Fetch a map tile, keeping a copy, or serve the kept copy when the network fails.
 * The tile server's caching policy still applies: the worker's fetch goes through the
 * browser's HTTP cache, which follows the server's caching headers, so the worker's
 * copy is used only while disconnected (which HTTP caching allows). A tile the server
 * marks no-store, an error and an unreadable (opaque) answer are never kept.
 * @param {Request} request - a request for a tile of the configured tile server
 * @returns {Promise<Response>} - the network answer, else the kept tile
 */
async function networkFirstMapTile(request) {
  try {
    const response = await fetch(request);
    if (isStorableMapTile(response))
      void saveMapTile(request, response.clone());
    return response;
  } catch (error) {
    const cachedTile = await caches.match(request, {
      cacheName: MAP_TILE_CACHE,
    });
    if (!cachedTile) throw error;
    return cachedTile;
  }
}

/**
 * Whether a tile answer may be kept: a readable success the server allows storing.
 * @param {Response} response - the tile server's answer
 * @returns {boolean} - true when the tile may be saved
 */
function isStorableMapTile(response) {
  const cacheControl = response.headers.get("cache-control") || "";
  return (
    response.ok &&
    response.type !== OPAQUE_RESPONSE_TYPE &&
    !NO_STORE_DIRECTIVE.test(cacheControl)
  );
}

/**
 * Keep a tile, then delete the oldest tiles past MAP_TILE_CACHE_MAX_ENTRIES.
 * @param {Request} request - the tile's request (the cache key)
 * @param {Response} response - a copy of the tile the cache may consume
 * @returns {Promise<void>} - settles once saved and trimmed; never rejects
 */
async function saveMapTile(request, response) {
  await putInCacheBestEffort(MAP_TILE_CACHE, request, response);
  await trimCacheBestEffort(MAP_TILE_CACHE, MAP_TILE_CACHE_MAX_ENTRIES);
}

/**
 * Delete a cache's oldest entries (Cache Storage lists them oldest first) until at most
 * maxEntries are left. A failure is logged and must never fail a fetch.
 * @param {string} cacheName - e.g. MAP_TILE_CACHE
 * @param {number} maxEntries - how many entries to keep
 * @returns {Promise<void>} - settles once trimmed (or failed); never rejects
 */
async function trimCacheBestEffort(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const requests = await cache.keys();
    const surplusCount = Math.max(0, requests.length - maxEntries);
    await Promise.all(
      requests.slice(0, surplusCount).map((request) => cache.delete(request)),
    );
  } catch (error) {
    console.warn(`Could not trim cache ${cacheName}:`, error);
  }
}

/**
 * Serve an app-shell file from the cache, fetching (and keeping) it when missing.
 * @param {Request} request - a same-origin static file request
 * @returns {Promise<Response>} - the cached file, else the network answer
 */
async function cacheFirst(request) {
  const cachedResponse = await caches.match(request, SHELL_MATCH_OPTIONS);
  if (cachedResponse) return cachedResponse;
  const response = await fetch(request);
  if (response.ok)
    void putInCacheBestEffort(SHELL_CACHE, request, response.clone());
  return response;
}

/**
 * Save a response copy without delaying the response itself. Caching is best-effort:
 * a failed write (e.g. storage quota exceeded) is logged and must never fail the fetch.
 * @param {string} cacheName - e.g. API_CACHE or SHELL_CACHE
 * @param {Request} request - the request the response answers (the cache key)
 * @param {Response} response - a clone the cache may consume
 * @returns {Promise<void>} - settles once saved (or failed); never rejects, so
 *   callers need not await it
 */
async function putInCacheBestEffort(cacheName, request, response) {
  try {
    const cache = await caches.open(cacheName);
    await cacheResponseQuietly(cache, request, response);
  } catch (error) {
    console.warn(`Could not open cache ${cacheName}:`, error);
  }
}

/**
 * Store a response copy without letting a cache failure (e.g. quota exceeded) break
 * the response already being returned to the page.
 * @param {Cache} cache - destination cache
 * @param {Request} request - the request the copy is stored under
 * @param {Response} response - the copy to store (already cloned by the caller)
 * @returns {Promise<void>} - always resolves
 */
function cacheResponseQuietly(cache, request, response) {
  return cache.put(request, response).catch((error) => {
    console.warn("Service worker could not cache", request.url, error);
  });
}
