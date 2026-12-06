/**
 * What the page (api.js) and the service worker (sw.js) agree on: the one source of
 * the response header that marks an API answer the worker served from its cache.
 *
 * sw.js is a classic script that Vite does not bundle, so it cannot import this
 * module. Instead the build and the dev server (build/serviceWorkerBuild.js) write
 * these values into its `const STALE_RESPONSE_HEADER_NAME = ...;` and
 * `const STALE_RESPONSE_HEADER_VALUE = ...;` lines, and a unit test checks that the
 * defaults written in sw.js itself match them.
 *
 * Nothing here may import other modules: the Vite config (run by Node) imports it too.
 * @module serviceWorkerContract
 */

/**
 * Response header the service worker adds to an API answer it served from its cache.
 * "cm" is the app's original short name (Community Map); the wire value is kept so
 * workers and pages of different deploys keep understanding each other.
 */
export const STALE_RESPONSE_HEADER_NAME = "x-cm-stale";

/** The stale header's value on a response served from the worker's cache. */
export const STALE_RESPONSE_HEADER_VALUE = "1";
