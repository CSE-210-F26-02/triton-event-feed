/* Triton Event Feed service worker (classic script).
 * - Pages (navigations): network-first, so a new deploy shows up on the next load;
 *   the cached page is the offline fallback.
 * - Other app files: cache-first (built files have content-hashed names, so a
 *   cached copy is never out of date); local previews always fetch current files.
 * - GET /api/*: network-first, falling back to the cached copy (marked with x-cm-stale: 1).
 * - Never cached: non-GET requests and the SSE notification stream.
 *
 * `vite build` replaces VERSION and SHELL below (build/serviceWorkerBuild.js):
 * VERSION becomes a hash of the build, so every deploy starts with fresh caches and
 * deletes the old ones, and SHELL becomes the list of every built file. The values
 * here are only used by the dev server.
 */
const VERSION = "dev";
const SHELL_CACHE = `cm-shell-${VERSION}`;
const API_CACHE = `cm-api-${VERSION}`;

/** The header that carries a login or service auth token. */
const AUTHORIZATION_HEADER = "authorization";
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
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icon.svg",
  "./assets/triton-120.webp",
  "./assets/triton-228.webp",
  "./assets/page-background.webp",
  "./src/main.js",
  "./src/app.js",
  "./src/api.js",
  "./src/cache.js",
  "./src/dom.js",
  "./src/events/dateSelection.js",
  "./src/events/eventDayGroups.js",
  "./src/events/eventDays.js",
  "./src/events/eventDistance.js",
  "./src/events/eventFormat.js",
  "./src/events/eventQuery.js",
  "./src/events/eventStatus.js",
  "./src/events/eventTimeZones.js",
  "./src/geo.js",
  "./src/records/devWriter.js",
  "./src/records/eventRecord.js",
  "./src/records/listenerRecord.js",
  "./src/records/tags.js",
  "./src/router.js",
  "./src/store.js",
  "./src/subscriptions.js",
  "./src/toast.js",
  "./src/util.js",
  "./src/views/compose/composeView.js",
  "./src/views/dateFilter.js",
  "./src/views/detail/detailView.js",
  "./src/views/filterBar.js",
  "./src/views/list/listView.js",
  "./src/views/loginView.js",
  "./src/views/map/mapView.js",
  "./src/views/statusBadges.js",
  "./src/xrpc/xrpcRequests.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  const currentCacheNames = new Set([SHELL_CACHE, API_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (cacheName) =>
                cacheName.startsWith("cm-") &&
                !currentCacheNames.has(cacheName),
            )
            .map((cacheName) => caches.delete(cacheName)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  // Never cache a request that proves who the user is (e.g. GET /api/notifications with
  // its service auth token): Cache Storage keeps the request with the response, and
  // any script on the page can read it. The browser fetches these directly.
  if (request.headers.has(AUTHORIZATION_HEADER)) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Leaflet/tiles: browser default
  const isApi = url.pathname.includes("/api/");
  if (
    isApi &&
    (url.pathname.endsWith("/api/notifications/stream") ||
      (request.headers.get("accept") || "").includes("text/event-stream"))
  )
    return;
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  event.respondWith(
    isApi
      ? networkFirst(request)
      : isLocal
        ? fetch(request, { cache: "no-store" }).catch(() => cacheFirst(request))
        : request.mode === "navigate"
          ? networkFirstPage(request)
          : cacheFirst(request),
  );
});

/**
 * Fetch the page from the network (keeping a copy), or serve the cached page offline.
 * @param {Request} request a navigation request
 * @returns {Promise<Response>} - the fresh page, else the cached shell
 */
async function networkFirstPage(request) {
  try {
    const response = await fetch(request);
    if (response.ok)
      putInCacheBestEffort(SHELL_CACHE, request, response.clone());
    return response;
  } catch (error) {
    const cachedResponse =
      (await caches.match(request, SHELL_MATCH_OPTIONS)) ||
      (await caches.match("./"));
    if (!cachedResponse) throw error;
    return cachedResponse;
  }
}

/**
 * Fetch an API response from the network (keeping a copy), or serve the cached copy
 * marked as stale when offline.
 * @param {Request} request a same-origin /api/ request
 * @returns {Promise<Response>} - the network answer, else the last cached one
 */
async function networkFirst(request) {
  const cache = await caches.open(API_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) putInCacheBestEffort(API_CACHE, request, response.clone());
    return response;
  } catch (error) {
    const cachedResponse = await cache.match(request);
    if (!cachedResponse) throw error; // let the page's own cache fallback handle it
    const headers = new Headers(cachedResponse.headers);
    headers.set("x-cm-stale", "1");
    return new Response(await cachedResponse.blob(), {
      status: cachedResponse.status,
      statusText: cachedResponse.statusText,
      headers,
    });
  }
}

/**
 * Serve an app-shell file from the cache, fetching (and keeping) it when missing.
 * @param {Request} request a same-origin static file request
 * @returns {Promise<Response>} - the cached file, else the network answer
 */
async function cacheFirst(request) {
  const cachedResponse = await caches.match(request, SHELL_MATCH_OPTIONS);
  if (cachedResponse) return cachedResponse;
  const response = await fetch(request);
  if (response.ok) putInCacheBestEffort(SHELL_CACHE, request, response.clone());
  return response;
}

/**
 * Save a response copy without delaying the response itself. Caching is best-effort:
 * a failed write (e.g. storage quota exceeded) is logged and must never fail the fetch.
 * @param {string} cacheName e.g. API_CACHE or SHELL_CACHE
 * @param {Request} request - the request the response answers (the cache key)
 * @param {Response} response a clone the cache may consume
 * @returns {void}
 */
function putInCacheBestEffort(cacheName, request, response) {
  caches
    .open(cacheName)
    .then((cache) => cacheResponseQuietly(cache, request, response))
    .catch((error) =>
      console.warn(`Could not open cache ${cacheName}:`, error),
    );
}

/**
 * Store a response copy without letting a cache failure (e.g. quota exceeded) break
 * the response already being returned to the page.
 * @param {Cache} cache destination cache
 * @param {Request} request the request the copy is stored under
 * @param {Response} response the copy to store (already cloned by the caller)
 * @returns {Promise<void>} always resolves
 */
function cacheResponseQuietly(cache, request, response) {
  return cache.put(request, response).catch((error) => {
    console.warn("Service worker could not cache", request.url, error);
  });
}
