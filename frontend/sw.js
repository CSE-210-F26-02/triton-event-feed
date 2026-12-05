/* Triton Event Feed service worker (classic script).
 * - Pages (navigations): network-first, so a new deploy shows up on the next load;
 *   the cached page is the offline fallback.
 * - Other app files: cache-first (built files have content-hashed names, so a
 *   cached copy is never out of date); local previews always fetch current files.
 * - GET /api/*: network-first, falling back to the cached copy (marked with the
 *   STALE_RESPONSE_HEADER_NAME header).
 * - Never cached: non-GET requests, requests carrying an Authorization header, and the
 *   SSE notification stream.
 *
 * build/serviceWorkerBuild.js serves this file (build and dev server) with VERSION,
 * SHELL and STALE_RESPONSE_HEADER_* replaced: VERSION is a per-build hash ("dev" on the
 * dev server), so each deploy gets fresh caches and deletes the old ones; SHELL lists
 * every built file (the source files on the dev server); the header comes from
 * src/serviceWorkerContract.js, shared with api.js. The values below are defaults.
 *
 * Hand-written rather than vite-plugin-pwa (Workbox): ignoreVary/ignoreSearch shell
 * matching, per-build API cache deletion, the localhost rule and the stale header would
 * all need custom Workbox code, and its runtime alone is ~3x this file's size.
 */
const VERSION = "dev";
const SHELL = ["./", "./index.html"];
const STALE_RESPONSE_HEADER_NAME = "x-cm-stale";
const STALE_RESPONSE_HEADER_VALUE = "1";

/**
 * Prefix of every cache this worker owns, so activation deletes only its own old caches.
 * "cm" is the app's original short name (Community Map); changing it would orphan the
 * caches browsers already hold.
 */
const CACHE_NAME_PREFIX = "cm-";
const SHELL_CACHE = `${CACHE_NAME_PREFIX}shell-${VERSION}`;
const API_CACHE = `${CACHE_NAME_PREFIX}api-${VERSION}`;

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
  const currentCacheNames = new Set([SHELL_CACHE, API_CACHE]);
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
 * Whether the browser should handle a request on its own, uncached: writes, requests
 * that prove who the user is, other origins (Leaflet, map tiles) and the live stream.
 * Requests with an Authorization header (e.g. GET /api/notifications with its service
 * auth token) are never cached: Cache Storage keeps the request with the response, and
 * any script on the page can read it.
 * @param {Request} request - the intercepted request
 * @param {URL} url - its parsed URL
 * @returns {boolean} - true when the worker must not answer it
 */
function isLeftToBrowser(request, url) {
  if (request.method !== CACHEABLE_METHOD) return true;
  if (request.headers.has(AUTHORIZATION_HEADER)) return true;
  if (url.origin !== self.location.origin) return true;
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
