/**
 * Hash-based routing so every event has a shareable URL that works on static hosting
 * (no server rewrites needed). Event routes look like `#/event/<host DID>/<record key>`:
 * the host's permanent account id and the event record's name in their account. The
 * record type is always EVENT_NSID, so the event's full address (its AT URI,
 * at://<DID>/<type>/<record key>) can be rebuilt from the hash alone. Terms:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * Group pages (#17) work the same way: `#/group/<creator DID>/<record key>`, with the
 * record type GROUP_NSID.
 * `#/subscriptions` is the signed-in user's "My subscriptions" page (#19).
 * Hashes that are not routes (e.g. the "#main" skip link) are ignored.
 * @module router
 */
import { buildAtUri, parseAtUri } from "./records/recordIdentifiers.js";
import { EVENT_NSID } from "./lexicon/eventSchema.js";
import { GROUP_NSID } from "./lexicon/groupSchema.js";

/** Prefix shared by all event routes. */
export const EVENT_ROUTE_PREFIX = "#/event/";

/** Prefix shared by all group page routes (#17). */
export const GROUP_ROUTE_PREFIX = "#/group/";

/** Hash of the "My subscriptions" page (#19). */
export const SUBSCRIPTIONS_ROUTE = "#/subscriptions";

/**
 * @typedef {{view: "list"} | {view: "event", uri: string|null} |
 *   {view: "group", uri: string|null} | {view: "subscriptions"}} Route
 * `uri: null` means the hash looked like an event or group route but could not be
 * parsed.
 */

/**
 * The routes that show one record, by view: their hash prefix and their record type.
 * @type {Readonly<Record<"event"|"group", {prefix: string, collection: string}>>}
 */
const RECORD_ROUTES = Object.freeze({
  event: { prefix: EVENT_ROUTE_PREFIX, collection: EVENT_NSID },
  group: { prefix: GROUP_ROUTE_PREFIX, collection: GROUP_NSID },
});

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
 * Build the hash of a page that shows one record.
 * @param {string} recordUri - the record's AT URI
 * @param {{prefix: string, collection: string}} recordRoute - a RECORD_ROUTES entry
 * @returns {string|null} - the hash, or null when the URI is not of that record type
 */
function recordHash(recordUri, { prefix, collection }) {
  const parsed = parseAtUri(recordUri);
  if (!parsed || parsed.collection !== collection) return null;
  return `${prefix}${encodeSegment(parsed.repoDid)}/${encodeSegment(parsed.recordKey)}`;
}

/**
 * Build the hash for an event's detail page.
 * @param {string} eventUri at:// URI of an EVENT_NSID record
 * @returns {string|null} e.g. "#/event/did:plc:abc/3kabc", or null for non-event URIs
 */
export const eventHash = (eventUri) =>
  recordHash(eventUri, RECORD_ROUTES.event);

/**
 * Build the hash for a group's page (#17).
 * @param {string} groupUri at:// URI of a GROUP_NSID record
 * @returns {string|null} e.g. "#/group/did:plc:abc/3kabc", or null for non-group URIs
 */
export const groupHash = (groupUri) =>
  recordHash(groupUri, RECORD_ROUTES.group);

/**
 * Parse the part of a record route after its prefix ("<DID>/<record key>").
 * @param {string} path - the hash without its route prefix
 * @param {"event"|"group"} view - which record page the hash is for
 * @returns {Route} - the route, with `uri: null` when the path is malformed
 */
function parseRecordPath(path, view) {
  const segments = path.split("/");
  if (segments.length !== 2) return { view, uri: null };
  const [repoDid, recordKey] = segments.map(decodeSegment);
  const looksValid =
    repoDid?.startsWith("did:") && recordKey && !/[/?#\s]/.test(recordKey);
  if (!looksValid) return { view, uri: null };
  const { collection } = RECORD_ROUTES[view];
  return { view, uri: buildAtUri(repoDid, collection, recordKey) };
}

/**
 * Parse a location hash into a route.
 * @param {string} hash e.g. window.location.hash
 * @returns {Route|null} null when the hash is not a route and should be ignored
 */
export function parseHash(hash = "") {
  if (hash === "" || hash === "#" || hash === "#/") return { view: "list" };
  if (hash === SUBSCRIPTIONS_ROUTE) return { view: "subscriptions" };
  for (const [view, { prefix }] of Object.entries(RECORD_ROUTES))
    if (hash.startsWith(prefix))
      return parseRecordPath(hash.slice(prefix.length), view);
  return null;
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
 *   openGroup(uri: string): void, openSubscriptions(): void, home(): void,
 *   current(): Route}} - the router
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

  /**
   * Navigate to a hash; re-sync when already there, so the page reloads its content.
   * @param {string|null} hash - the route's hash (null: not a route, a no-op)
   * @returns {void}
   */
  const navigateTo = (hash) => {
    if (hash && browserWindow.location.hash !== hash)
      browserWindow.location.hash = hash;
    else if (hash) sync();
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
      navigateTo(eventHash(uri));
    },
    /**
     * Navigate to a group's page (a no-op for URIs that are not groups).
     * @param {string} uri - the group record's AT URI
     * @returns {void}
     */
    openGroup(uri) {
      navigateTo(groupHash(uri));
    },
    /** Navigate to "My subscriptions" (re-syncs when already there). */
    openSubscriptions() {
      navigateTo(SUBSCRIPTIONS_ROUTE);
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
