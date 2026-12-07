/**
 * A harness for unit-testing frontend/sw.js: it runs the worker's source in an isolated
 * Node context with fake worker globals (self, caches, fetch), so its listeners and
 * top-level functions can be called directly. Shared by sw.test.js and
 * swMapCaching.test.js.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { vi } from "vitest";
import { replaceConstantDeclaration } from "../build/serviceWorkerBuild.js";

/** The hand-written service worker, as the dev server would read it. */
export const SERVICE_WORKER_SOURCE = readFileSync(
  resolve(__dirname, "../sw.js"),
  "utf8",
);

/** The origin the fake worker runs on. */
export const ORIGIN = "https://feed.example";

/**
 * Let pending promise callbacks and timers run.
 * @returns {Promise<void>} - resolves on the next turn of the event loop
 */
export const flush = () =>
  new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/**
 * Fake Cache whose `put` can be made to reject (e.g. storage quota exceeded).
 * @param {{putError?: Error}} [options] - putError: what `put` rejects with
 * @returns {{put: import("vitest").Mock, match: import("vitest").Mock}} - the cache
 */
export function fakeCache({ putError } = {}) {
  return {
    put: vi.fn(() => (putError ? Promise.reject(putError) : Promise.resolve())),
    match: vi.fn(async () => undefined),
  };
}

/**
 * The worker's source with some of its build-time constants replaced, as
 * build/serviceWorkerBuild.js would write them.
 * @param {Record<string, unknown>} valuesByConstantName - e.g. {MAP_LIBRARY_URLS: [...]}
 * @returns {string} - the worker source to load
 */
export const serviceWorkerSourceWith = (valuesByConstantName) =>
  Object.entries(valuesByConstantName).reduce(
    (source, [constantName, value]) =>
      replaceConstantDeclaration(source, constantName, value),
    SERVICE_WORKER_SOURCE,
  );

/** A line every version of the worker source starts its build constants with. */
const SERVICE_WORKER_MARKER = "const SHELL = ";

/**
 * Refuse to run anything but the worker's source, so the harness never executes
 * arbitrary text.
 * @param {unknown} source - what loadServiceWorker was asked to run
 * @returns {void} - returns normally when the source is the worker's
 * @throws {TypeError} when the source is not text or not the service worker
 */
function assertIsServiceWorkerSource(source) {
  if (typeof source !== "string" || !source.includes(SERVICE_WORKER_MARKER))
    throw new TypeError("loadServiceWorker only runs frontend/sw.js");
}

/**
 * Evaluate sw.js in an isolated context with fake worker globals.
 * Top-level function declarations become properties of the returned sandbox.
 * @param {{cache: object, fetchImpl: Function, source?: string}} dependencies - the
 *   cache every caches.open returns, the fake network, and the worker source (default:
 *   frontend/sw.js as written)
 * @returns {{sandbox: object, listeners: Record<string, Function>,
 *   warn: import("vitest").Mock}} - the worker's globals, its event listeners, and the
 *   console.warn mock
 */
export function loadServiceWorker({
  cache,
  fetchImpl,
  source = SERVICE_WORKER_SOURCE,
}) {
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
  assertIsServiceWorkerSource(source);
  // Running code from a string is safe here: the source is the repo's own sw.js (or that
  // file with build-time constants filled in, by the same function the build uses),
  // never user input, and it runs in a fresh context that only sees the fakes above.
  // A plain import cannot be used: sw.js is a classic worker script, not a module, so its
  // top-level functions are only reachable through the context it runs in.
  runInNewContext(source, sandbox); // NOSONAR: reviewed above, test-only and trusted source
  return { sandbox, listeners, warn };
}

/**
 * Dispatch a fake fetch event and return the promise passed to respondWith.
 * @param {Function} fetchListener - the worker's "fetch" listener
 * @param {string} pathOrUrl - a same-origin path, or a full URL of another origin
 * @returns {Promise<Response>|null} - what the worker answered, or null when it left
 *   the request to the browser
 */
export function dispatchFetch(fetchListener, pathOrUrl) {
  let responsePromise = null;
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `${ORIGIN}${pathOrUrl}`;
  fetchListener({
    request: new Request(url),
    respondWith: (promise) => (responsePromise = promise),
  });
  return responsePromise;
}
