import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  STALE_RESPONSE_HEADER_NAME,
  STALE_RESPONSE_HEADER_VALUE,
} from "../src/serviceWorkerContract.js";

const SERVICE_WORKER_SOURCE = readFileSync(
  resolve(__dirname, "../sw.js"),
  "utf8",
);
const ORIGIN = "https://feed.example";
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/**
 * Fake Cache whose `put` can be made to reject (e.g. storage quota exceeded).
 * @param {{putError?: Error}} [opts]
 * @returns {{put: import("vitest").Mock, match: import("vitest").Mock}}
 */
function fakeCache({ putError } = {}) {
  return {
    put: vi.fn(() => (putError ? Promise.reject(putError) : Promise.resolve())),
    match: vi.fn(async () => undefined),
  };
}

/**
 * Evaluate sw.js in an isolated context with fake worker globals.
 * Top-level function declarations become properties of the returned sandbox.
 * @param {{cache: object, fetchImpl: Function}} deps
 * @returns {{sandbox: object, listeners: Record<string, Function>, warn: import("vitest").Mock}}
 */
function loadServiceWorker({ cache, fetchImpl }) {
  const listeners = {};
  const warn = vi.fn();
  const sandbox = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type, listener) => (listeners[type] = listener),
    },
    caches: {
      open: vi.fn(async () => cache),
      match: vi.fn(async () => undefined),
    },
    fetch: fetchImpl,
    console: { warn },
    URL,
    Headers,
    Response,
  };
  runInNewContext(SERVICE_WORKER_SOURCE, sandbox);
  return { sandbox, listeners, warn };
}

/**
 * Dispatch a fake fetch event and return the promise passed to respondWith.
 * @param {Function} fetchListener the worker's "fetch" listener
 * @param {string} path same-origin path to request
 * @returns {Promise<Response>}
 */
function dispatchFetch(fetchListener, path) {
  let responsePromise = null;
  fetchListener({
    request: new Request(`${ORIGIN}${path}`),
    respondWith: (promise) => (responsePromise = promise),
  });
  return responsePromise;
}

describe("service worker cache writes", () => {
  it("cacheResponseQuietly resolves and logs when cache.put rejects", async () => {
    const cache = fakeCache({ putError: new Error("QuotaExceededError") });
    const { sandbox, warn } = loadServiceWorker({ cache, fetchImpl: vi.fn() });
    const request = new Request(`${ORIGIN}/api/events`);
    await expect(
      sandbox.cacheResponseQuietly(cache, request, new Response("x")),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("could not cache"),
      request.url,
      expect.any(Error),
    );
  });

  it("cacheResponseQuietly stores the response when the cache is healthy", async () => {
    const cache = fakeCache();
    const { sandbox, warn } = loadServiceWorker({ cache, fetchImpl: vi.fn() });
    const request = new Request(`${ORIGIN}/index.html`);
    const response = new Response("ok");
    await sandbox.cacheResponseQuietly(cache, request, response);
    expect(cache.put).toHaveBeenCalledWith(request, response);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["network-first API", "/api/events"],
    ["cache-first shell", "/styles.css"],
  ])(
    "%s still returns the network response when caching fails",
    async (_label, path) => {
      const cache = fakeCache({ putError: new Error("quota") });
      const fetchImpl = vi.fn(async () => new Response("fresh"));
      const { listeners, warn } = loadServiceWorker({ cache, fetchImpl });
      const response = await dispatchFetch(listeners.fetch, path);
      expect(await response.text()).toBe("fresh");
      await flush();
      expect(cache.put).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
    },
  );

  it("serves cached shell files offline even when they were stored with Vary: Origin", async () => {
    const cache = fakeCache();
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { sandbox, listeners } = loadServiceWorker({
      cache,
      fetchImpl: offline,
    });
    const cachedBundle = new Response("bundle");
    sandbox.caches.match = vi.fn(async () => cachedBundle);
    const response = await dispatchFetch(listeners.fetch, "/assets/app.js");
    expect(response).toBe(cachedBundle);
    expect(sandbox.caches.match).toHaveBeenCalledWith(
      expect.any(Request),
      expect.objectContaining({ ignoreSearch: true, ignoreVary: true }),
    );
  });

  it("does not cache non-OK responses", async () => {
    const cache = fakeCache();
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 500 }));
    const { listeners } = loadServiceWorker({ cache, fetchImpl });
    const response = await dispatchFetch(listeners.fetch, "/api/events");
    expect(response.status).toBe(500);
    expect(cache.put).not.toHaveBeenCalled();
  });
});

describe("service worker and login data", () => {
  it("leaves requests with an Authorization header to the browser, uncached", async () => {
    const cache = fakeCache();
    const fetchImpl = vi.fn(async () => new Response("[]"));
    const { listeners } = loadServiceWorker({ cache, fetchImpl });
    let handled = false;
    listeners.fetch({
      request: new Request(
        `${ORIGIN}/api/notifications?subscriberId=did:plc:a`,
        {
          headers: { Authorization: "Bearer service-auth-token" },
        },
      ),
      respondWith: () => (handled = true),
    });
    await flush();
    expect(handled).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it.each([
    ["a write", "/api/events", { method: "POST" }],
    ["the notification stream", "/api/notifications/stream?ticket=t", {}],
    [
      "an event-stream request",
      "/api/other",
      { headers: { Accept: "text/event-stream" } },
    ],
    ["another origin", "https://tiles.example/1/2/3.png", {}],
  ])("leaves %s to the browser", async (_label, path, requestInit) => {
    const cache = fakeCache();
    const fetchImpl = vi.fn(async () => new Response("[]"));
    const { listeners } = loadServiceWorker({ cache, fetchImpl });
    let handled = false;
    const url = path.startsWith("http") ? path : `${ORIGIN}${path}`;
    listeners.fetch({
      request: new Request(url, requestInit),
      respondWith: () => (handled = true),
    });
    await flush();
    expect(handled).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still caches the public API (no Authorization header)", async () => {
    const cache = fakeCache();
    const fetchImpl = vi.fn(async () => new Response("[]"));
    const { listeners } = loadServiceWorker({ cache, fetchImpl });
    await dispatchFetch(listeners.fetch, "/api/events");
    await flush();
    expect(cache.put).toHaveBeenCalledOnce();
  });
});

describe("service worker offline API answers", () => {
  it("serves the cached API answer offline with the stale header", async () => {
    const cache = fakeCache();
    cache.match = vi.fn(
      async () =>
        new Response('{"events":[]}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { listeners } = loadServiceWorker({ cache, fetchImpl: offline });
    const response = await dispatchFetch(listeners.fetch, "/api/events");
    expect(response.headers.get(STALE_RESPONSE_HEADER_NAME)).toBe(
      STALE_RESPONSE_HEADER_VALUE,
    );
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe('{"events":[]}');
  });

  it("lets the page's own fallback handle an uncached API request offline", async () => {
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { listeners } = loadServiceWorker({
      cache: fakeCache(),
      fetchImpl: offline,
    });
    await expect(
      dispatchFetch(listeners.fetch, "/api/events?before=x"),
    ).rejects.toThrow("Failed to fetch");
  });
});

describe("service worker activation", () => {
  it("deletes only this worker's caches from earlier builds", async () => {
    const { sandbox } = loadServiceWorker({
      cache: fakeCache(),
      fetchImpl: vi.fn(),
    });
    sandbox.caches.keys = vi.fn(async () => [
      "cm-shell-dev",
      "cm-api-dev",
      "cm-shell-build-old",
      "cm-api-build-old",
      "another-site-cache",
    ]);
    sandbox.caches.delete = vi.fn(async () => true);
    await sandbox.deleteOldCaches();
    expect(sandbox.caches.delete.mock.calls.map(([name]) => name)).toEqual([
      "cm-shell-build-old",
      "cm-api-build-old",
    ]);
  });
});

describe("install and activate", () => {
  it("installs by saving the app shell, then takes over without waiting", async () => {
    const steps = [];
    const cache = {
      ...fakeCache(),
      addAll: vi.fn(async () => steps.push("save shell")),
    };
    const { sandbox, listeners } = loadServiceWorker({
      cache,
      fetchImpl: vi.fn(),
    });
    sandbox.self.skipWaiting = vi.fn(async () => steps.push("skip waiting"));
    let installation;
    listeners.install({ waitUntil: (promise) => (installation = promise) });
    await installation;
    expect(cache.addAll).toHaveBeenCalledWith(["./", "./index.html"]);
    expect(steps).toEqual(["save shell", "skip waiting"]);
  });

  it("activates by deleting old caches, then controlling open pages", async () => {
    const steps = [];
    const { sandbox, listeners } = loadServiceWorker({
      cache: fakeCache(),
      fetchImpl: vi.fn(),
    });
    sandbox.caches.keys = vi.fn(async () => ["cm-shell-build-old"]);
    sandbox.caches.delete = vi.fn(async () => steps.push("delete old cache"));
    sandbox.self.clients = {
      claim: vi.fn(async () => steps.push("claim pages")),
    };
    let activation;
    listeners.activate({ waitUntil: (promise) => (activation = promise) });
    await activation;
    expect(steps).toEqual(["delete old cache", "claim pages"]);
  });

  it("does not let a failed cache open reject a best-effort save", async () => {
    const { sandbox, warn } = loadServiceWorker({
      cache: fakeCache(),
      fetchImpl: vi.fn(),
    });
    sandbox.caches.open = vi.fn(async () => Promise.reject(new Error("quota")));
    await expect(
      sandbox.putInCacheBestEffort(
        "cm-api-dev",
        new Request(`${ORIGIN}/api/events`),
        new Response("x"),
      ),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});
