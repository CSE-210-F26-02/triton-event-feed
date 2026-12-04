/**
 * Hash-based routing so every event has a shareable URL that works on static hosting
 * (no server rewrites needed). Event routes look like `#/event/<host DID>/<record key>`:
 * the host's permanent account id and the event record's name in their account. The
 * record type is always EVENT_NSID, so the event's full address (its AT URI,
 * at://<DID>/<type>/<record key>) can be rebuilt from the hash alone. Terms:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * `#/subscriptions` is the signed-in user's "My subscriptions" page (#19).
 * Hashes that are not routes (e.g. the "#main" skip link) are ignored.
 * @module router
 */
import { buildAtUri, parseAtUri } from "./records/recordIdentifiers.js";
import { EVENT_NSID } from "./lexicon/eventSchema.js";

/** Prefix shared by all event routes. */
export const EVENT_ROUTE_PREFIX = "#/event/";

/** Hash of the "My subscriptions" page (#19). */
export const SUBSCRIPTIONS_ROUTE = "#/subscriptions";

/**
 * @typedef {{view: "list"} | {view: "event", uri: string|null} |
 *   {view: "subscriptions"}} Route
 * `uri: null` means the hash looked like an event route but could not be parsed.
 */

/**
 * Encode one path segment, keeping ":" readable (DIDs are full of them).
 * @param {string} segment - the raw segment, e.g. a DID
 * @returns {string} - the segment, safe to put in the URL hash
 */
const encodeSegment = (segment) =>
  encodeURIComponent(segment).replaceAll(/%3A/gi, ":");

/**
 * Decode one path segment, or null when it is malformed (e.g. a stray "%").
 * @param {string} segment - the segment as it appears in the URL hash
 * @returns {string|null} - the decoded segment, or null when it is malformed
 */
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Build the hash for an event's detail page.
 * @param {string} eventUri at:// URI of an EVENT_NSID record
 * @returns {string|null} e.g. "#/event/did:plc:abc/3kabc", or null for non-event URIs
 */
export function eventHash(eventUri) {
  const parsed = parseAtUri(eventUri);
  if (!parsed || parsed.collection !== EVENT_NSID) return null;
  return `${EVENT_ROUTE_PREFIX}${encodeSegment(parsed.repoDid)}/${encodeSegment(parsed.recordKey)}`;
}

/**
 * Parse a location hash into a route.
 * @param {string} hash e.g. window.location.hash
 * @returns {Route|null} null when the hash is not a route and should be ignored
 */
export function parseHash(hash = "") {
  if (hash === "" || hash === "#" || hash === "#/") return { view: "list" };
  if (hash === SUBSCRIPTIONS_ROUTE) return { view: "subscriptions" };
  if (!hash.startsWith(EVENT_ROUTE_PREFIX)) return null;
  const segments = hash.slice(EVENT_ROUTE_PREFIX.length).split("/");
  if (segments.length !== 2) return { view: "event", uri: null };
  const [repoDid, recordKey] = segments.map(decodeSegment);
  const looksValid =
    repoDid?.startsWith("did:") && recordKey && !/[/?#\s]/.test(recordKey);
  if (!looksValid) return { view: "event", uri: null };
  return { view: "event", uri: buildAtUri(repoDid, EVENT_NSID, recordKey) };
}

/**
 * Absolute, shareable URL for an event (for "Copy link").
 * @param {string} eventUri - the event's AT URI
 * @param {{origin: string, pathname: string, search: string}} [location] - the page's
 *   address (default: the current page)
 * @returns {string|null} - the link, or null when the URI is not an event's
 */
export function shareUrl(eventUri, location = globalThis.location) {
  const hash = eventHash(eventUri);
  if (!hash) return null;
  const { origin, pathname, search } = location;
  return `${origin}${pathname}${search}${hash}`;
}

/**
 * Create the router. Navigation works at once; route changes are only reported after
 * `start(onChange)`, which calls `onChange(route)` for the current route and on every
 * change. Starting separately lets the views that navigate (e.g. "open this event") be
 * created before the function that shows a route, which needs those views.
 * @param {{win?: Window}} [dependencies] - the browser window (injected for tests)
 * @returns {{start(onChange: (route: Route) => void): void, openEvent(uri: string): void,
 *   openSubscriptions(): void, home(): void, current(): Route}} - the router
 */
export function createRouter({ win: browserWindow = globalThis.window } = {}) {
  let route = { view: "list" };
  let onChange = () => {};

  /** Re-read the hash; non-route hashes keep the current route. */
  const sync = () => {
    const nextRoute = parseHash(browserWindow.location.hash);
    if (!nextRoute) return;
    route = nextRoute;
    onChange(route);
  };

  return {
    start(routeChanged) {
      if (typeof routeChanged !== "function")
        throw new TypeError("router.start needs an onChange function");
      onChange = routeChanged;
      browserWindow.addEventListener("hashchange", sync);
      sync();
    },
    /**
     * Navigate to an event (a no-op for URIs that are not events).
     * @param {string} uri - the event's AT URI
     * @returns {void}
     */
    openEvent(uri) {
      const hash = eventHash(uri);
      if (hash && browserWindow.location.hash !== hash)
        browserWindow.location.hash = hash;
      else if (hash) sync();
    },
    /** Navigate to "My subscriptions" (re-syncs when already there). */
    openSubscriptions() {
      if (browserWindow.location.hash !== SUBSCRIPTIONS_ROUTE)
        browserWindow.location.hash = SUBSCRIPTIONS_ROUTE;
      else sync();
    },
    /** Navigate back to the list/map, leaving a clean URL (no trailing "#"). */
    home() {
      const { pathname, search } = browserWindow.location;
      browserWindow.history.pushState(null, "", `${pathname}${search}`);
      sync();
    },
    current: () => route,
  };
}
