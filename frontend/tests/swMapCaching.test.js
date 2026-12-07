/**
 * frontend/sw.js, offline map (#30): the tiles of the configured tile server are kept
 * for offline use (network-first, within the server's caching policy, capped), and the
 * pinned Leaflet files are served cache-first. Other sites stay with the browser.
 */
import { describe, expect, it, vi } from "vitest";
import { tileUrlPatternSource } from "../build/serviceWorkerMapSettings.js";
import {
  dispatchFetch,
  fakeCache,
  flush,
  loadServiceWorker,
  serviceWorkerSourceWith,
} from "./serviceWorkerHarness.js";

const TILE_URL_TEMPLATE = "https://tiles.example/{z}/{x}/{y}.png";
const TILE_URL = "https://tiles.example/15/5657/13181.png";
const LEAFLET_SCRIPT_URL = "https://cdn.example/leaflet@1.9.4/leaflet.js";
const MAP_TILE_CACHE_NAME = "cm-map-tiles";

/** sw.js as a build with a tile server and the Leaflet script would serve it. */
const MAP_WORKER_SOURCE = serviceWorkerSourceWith({
  MAP_TILE_URL_PATTERN: tileUrlPatternSource(TILE_URL_TEMPLATE),
  MAP_LIBRARY_URLS: [LEAFLET_SCRIPT_URL],
});

/** A fake network that is down. */
const offlineNetwork = () =>
  vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });

/**
 * A tile answer from the tile server.
 * @param {Record<string, string>} [headers] - its response headers
 * @returns {Response} - a 200 PNG response
 */
const tileResponse = (headers = {}) =>
  new Response("tile-bytes", {
    status: 200,
    headers: { "content-type": "image/png", ...headers },
  });

/**
 * A fake cache that also lists and deletes its entries (for the size cap).
 * @param {string[]} storedUrls - the URLs already stored, oldest first
 * @returns {object} - the cache, with put/match/keys/delete mocks
 */
function listingCache(storedUrls) {
  return {
    ...fakeCache(),
    keys: vi.fn(async () => storedUrls.map((url) => new Request(url))),
    delete: vi.fn(async () => true),
  };
}

/**
 * Load the map-configured worker.
 * @param {{cache?: object, fetchImpl: Function}} dependencies - the cache and network
 * @returns {ReturnType<typeof loadServiceWorker>} - the loaded worker
 */
const loadMapWorker = ({ cache = fakeCache(), fetchImpl }) =>
  loadServiceWorker({ cache, fetchImpl, source: MAP_WORKER_SOURCE });

describe("service worker map tiles: which requests it answers", () => {
  it("answers requests for the configured tile server's tiles", () => {
    const fetchImpl = vi.fn(async () => tileResponse());
    const { listeners } = loadMapWorker({ fetchImpl });
    expect(dispatchFetch(listeners.fetch, TILE_URL)).not.toBeNull();
  });

  it.each([
    ["another tile server", "https://other-tiles.example/15/5657/13181.png"],
    ["another path on the tile server", "https://tiles.example/about.html"],
    ["another Leaflet file", "https://cdn.example/leaflet@1.9.4/other.js"],
  ])("leaves %s to the browser", (_label, url) => {
    const fetchImpl = vi.fn();
    const { listeners } = loadMapWorker({ fetchImpl });
    expect(dispatchFetch(listeners.fetch, url)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("caches no tile when the build configured none (the default sw.js)", () => {
    const fetchImpl = vi.fn();
    const { listeners } = loadServiceWorker({ cache: fakeCache(), fetchImpl });
    expect(dispatchFetch(listeners.fetch, TILE_URL)).toBeNull();
  });

  it("turns tile caching off, with a warning, when the pattern is broken", () => {
    const { listeners, warn } = loadServiceWorker({
      cache: fakeCache(),
      fetchImpl: vi.fn(),
      source: serviceWorkerSourceWith({ MAP_TILE_URL_PATTERN: "([" }),
    });
    // The error comes from the worker's own context, so it is matched by name.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Map tiles"),
      expect.objectContaining({ name: "SyntaxError" }),
    );
    expect(dispatchFetch(listeners.fetch, TILE_URL)).toBeNull();
  });
});

describe("service worker map tiles: online", () => {
  it("returns the network tile and keeps a copy in the map tile cache", async () => {
    const cache = listingCache([TILE_URL]);
    const fetchImpl = vi.fn(async () => tileResponse());
    const { sandbox, listeners } = loadMapWorker({ cache, fetchImpl });
    const response = await dispatchFetch(listeners.fetch, TILE_URL);
    expect(await response.text()).toBe("tile-bytes");
    await flush();
    expect(sandbox.caches.open).toHaveBeenCalledWith(MAP_TILE_CACHE_NAME);
    expect(cache.put).toHaveBeenCalledOnce();
    expect(cache.delete).not.toHaveBeenCalled(); // under the cap
  });

  it.each([
    [
      "the server forbids storing it",
      tileResponse({ "cache-control": "no-store" }),
    ],
    [
      "no-store is one of several directives",
      tileResponse({ "cache-control": "private, No-Store" }),
    ],
    ["the server answered an error", new Response("gone", { status: 404 })],
  ])("keeps no copy when %s", async (_label, networkResponse) => {
    const cache = listingCache([]);
    const fetchImpl = vi.fn(async () => networkResponse);
    const { listeners } = loadMapWorker({ cache, fetchImpl });
    const response = await dispatchFetch(listeners.fetch, TILE_URL);
    expect(response).toBe(networkResponse);
    await flush();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("keeps no copy of an unreadable (opaque) answer", async () => {
    const cache = listingCache([]);
    const opaqueResponse = {
      ok: true,
      type: "opaque",
      headers: new Headers(),
      clone: vi.fn(),
    };
    const { listeners } = loadMapWorker({
      cache,
      fetchImpl: vi.fn(async () => opaqueResponse),
    });
    expect(await dispatchFetch(listeners.fetch, TILE_URL)).toBe(opaqueResponse);
    await flush();
    expect(opaqueResponse.clone).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("keeps a tile with a max-age (the HTTP cache decides freshness)", async () => {
    const cache = listingCache([]);
    const fetchImpl = vi.fn(async () =>
      tileResponse({ "cache-control": "max-age=604800" }),
    );
    const { listeners } = loadMapWorker({ cache, fetchImpl });
    await dispatchFetch(listeners.fetch, TILE_URL);
    await flush();
    expect(cache.put).toHaveBeenCalledOnce();
  });
});

describe("service worker map tiles: offline", () => {
  it("serves the kept tile when the network fails", async () => {
    const { sandbox, listeners } = loadMapWorker({
      fetchImpl: offlineNetwork(),
    });
    const keptTile = tileResponse();
    sandbox.caches.match = vi.fn(async () => keptTile);
    const response = await dispatchFetch(listeners.fetch, TILE_URL);
    expect(response).toBe(keptTile);
    expect(sandbox.caches.match).toHaveBeenCalledWith(expect.any(Request), {
      cacheName: MAP_TILE_CACHE_NAME,
    });
  });

  it("fails like the network when the tile was never kept", async () => {
    const { listeners } = loadMapWorker({ fetchImpl: offlineNetwork() });
    await expect(dispatchFetch(listeners.fetch, TILE_URL)).rejects.toThrow(
      "Failed to fetch",
    );
  });
});

describe("service worker map tiles: size cap", () => {
  it("deletes the oldest tiles past the cap, keeping the newest", async () => {
    const storedUrls = Array.from(
      { length: 302 },
      (_unused, index) => `https://tiles.example/15/${index}/0.png`,
    );
    const cache = listingCache(storedUrls);
    const { sandbox } = loadMapWorker({ cache, fetchImpl: vi.fn() });
    await sandbox.trimCacheBestEffort(MAP_TILE_CACHE_NAME, 300);
    expect(cache.delete.mock.calls.map(([request]) => request.url)).toEqual([
      storedUrls[0],
      storedUrls[1],
    ]);
  });

  it("logs, and never rejects, when the cache cannot be listed", async () => {
    const cache = {
      ...fakeCache(),
      keys: vi.fn(async () => Promise.reject(new Error("broken"))),
    };
    const { sandbox, warn } = loadMapWorker({ cache, fetchImpl: vi.fn() });
    await expect(
      sandbox.trimCacheBestEffort(MAP_TILE_CACHE_NAME, 300),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(MAP_TILE_CACHE_NAME),
      expect.any(Error),
    );
  });
});

describe("service worker map library", () => {
  it("serves the pinned Leaflet file from the cache when kept", async () => {
    const fetchImpl = vi.fn();
    const { sandbox, listeners } = loadMapWorker({ fetchImpl });
    const keptScript = new Response("leaflet");
    sandbox.caches.match = vi.fn(async () => keptScript);
    expect(await dispatchFetch(listeners.fetch, LEAFLET_SCRIPT_URL)).toBe(
      keptScript,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fetches and keeps the Leaflet file the first time", async () => {
    const cache = fakeCache();
    const fetchImpl = vi.fn(async () => new Response("leaflet"));
    const { listeners } = loadMapWorker({ cache, fetchImpl });
    const response = await dispatchFetch(listeners.fetch, LEAFLET_SCRIPT_URL);
    expect(await response.text()).toBe("leaflet");
    await flush();
    expect(cache.put).toHaveBeenCalledOnce();
  });
});

describe("service worker activation keeps the map tiles", () => {
  it("does not delete the map tile cache with the old builds' caches", async () => {
    const { sandbox } = loadMapWorker({ fetchImpl: vi.fn() });
    sandbox.caches.keys = vi.fn(async () => [
      MAP_TILE_CACHE_NAME,
      "cm-shell-build-old",
    ]);
    sandbox.caches.delete = vi.fn(async () => true);
    await sandbox.deleteOldCaches();
    expect(sandbox.caches.delete.mock.calls.map(([name]) => name)).toEqual([
      "cm-shell-build-old",
    ]);
  });
});
