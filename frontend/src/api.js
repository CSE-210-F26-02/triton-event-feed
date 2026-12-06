/**
 * HTTP client for the Triton Event Feed AppView (docs/projects/triton-event-feed/CONTRACTS.md).
 * "AppView" is the AT Protocol name for our backend: it collects the event records hosts
 * save in their own accounts and serves them as a searchable index.
 *
 * Every GET resolves to `{data, stale}`. On network failure, timeout or 5xx, a GET falls
 * back to the last cached response with `stale: true` (and `savedAt`). Writes never fall back.
 * @module api
 */
import { createCache } from "./cache.js";
import {
  STALE_RESPONSE_HEADER_NAME,
  STALE_RESPONSE_HEADER_VALUE,
} from "./serviceWorkerContract.js";

/** Error for non-2xx responses (and offline with nothing cached). */
export class ApiError extends Error {
  /**
   * Create an API error.
   * @param {string} message - what went wrong, shown to the user
   * @param {{status?: number, body?: any, offline?: boolean}} [info] - the HTTP status
   *   (0 when no response arrived), the parsed error body, and whether the request
   *   failed because the network was unreachable
   */
  constructor(message, { status = 0, body = null, offline = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.offline = offline;
  }
}

/**
 * Serialize params; arrays become repeated keys, empty values are dropped.
 * @param {Record<string, any>} [params] - the query parameters, by name
 * @returns {string} - query string including leading "?" (or "")
 */
export function toQueryString(params = {}) {
  const searchParams = new URLSearchParams();
  for (const [paramName, paramValue] of Object.entries(params)) {
    for (const singleValue of Array.isArray(paramValue)
      ? paramValue
      : [paramValue]) {
      if (singleValue != null && singleValue !== "")
        searchParams.append(paramName, String(singleValue));
    }
  }
  const queryString = searchParams.toString();
  return queryString ? `?${queryString}` : "";
}

/** How long a request may take before it is abandoned (and a GET falls back). */
export const DEFAULT_TIMEOUT_MS = 8000;

/** HTTP statuses the client treats specially. */
const HTTP_NO_CONTENT = 204;
const HTTP_FIRST_SERVER_ERROR = 500;

/**
 * The Authorization header carrying a service auth token (proof of which account is
 * asking; see serviceAuth.js).
 * @param {string} authToken - the token
 * @returns {Record<string, string>} - {Authorization: "Bearer <token>"}
 */
const bearer = (authToken) => ({ Authorization: `Bearer ${authToken}` });

/** ApiError messages. */
const OFFLINE_MESSAGE = "Network unavailable";
const INVALID_JSON_MESSAGE = "The server sent a response that is not JSON";

/**
 * @typedef {{data: any, stale: boolean, savedAt?: number}} GetResult
 */

/**
 * Everything one API client needs to send requests.
 * @typedef {object} ApiClientContext
 * @property {string} root - the API base URL without a trailing "/"
 * @property {typeof fetch} fetchImpl - sends HTTP requests
 * @property {import('./cache.js').Cache} cache - the last good GET responses
 * @property {number} timeoutMs - the request timeout
 */

/**
 * Build a request URL.
 * @param {ApiClientContext} client - the client
 * @param {string} path - e.g. "/api/events"
 * @param {Record<string, any>} [params] - query parameters
 * @returns {string} - the full URL
 */
const buildUrl = (client, path, params) =>
  `${client.root}${path}${toQueryString(params)}`;

/**
 * Send one HTTP request with a JSON body (if any), abandoning it after the timeout.
 * @param {ApiClientContext} client - the client
 * @param {string} method - e.g. "GET" or "POST"
 * @param {string} requestUrl - the full URL
 * @param {object} [body] - the JSON body, for writes
 * @param {Record<string, string>} [extraHeaders] - more headers, e.g. Authorization
 * @returns {Promise<Response>} - the response, whatever its status
 * @throws {Error} when the network fails or the timeout passes (fetch rejects)
 */
async function request(client, method, requestUrl, body, extraHeaders = {}) {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), client.timeoutMs);
  try {
    const requestInit = {
      method,
      signal: abortController.signal,
      headers: { Accept: "application/json", ...extraHeaders },
    };
    if (body !== undefined) {
      requestInit.headers["Content-Type"] = "application/json";
      requestInit.body = JSON.stringify(body);
    }
    return await client.fetchImpl(requestUrl, requestInit);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decode a response body as JSON.
 * @param {Response} response - the response to read
 * @returns {Promise<any>} - the decoded body, or null when it is empty
 * @throws {ApiError} when the body is not valid JSON
 */
async function parse(response) {
  if (response.status === HTTP_NO_CONTENT) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(INVALID_JSON_MESSAGE, { status: response.status });
  }
}

/**
 * The ApiError for a failed response, with its decoded body when there is one.
 * @param {Response} response - a non-2xx response
 * @returns {Promise<ApiError>} - the error to throw
 */
async function errorFrom(response) {
  let body = null;
  try {
    body = await parse(response);
  } catch {
    /* non-JSON error body */
  }
  return new ApiError(`HTTP ${response.status}`, {
    status: response.status,
    body,
  });
}

/**
 * Answer a failed GET from the cache, marked stale.
 * @param {ApiClientContext} client - the client
 * @param {string} requestUrl - the URL that failed
 * @param {boolean} useCache - false for requests that must never be served stale
 * @param {unknown} error - why the request failed
 * @returns {GetResult} - the cached response
 * @throws {ApiError} the server's error, or an offline error, when nothing is cached
 */
function fallback(client, requestUrl, useCache, error) {
  const cachedEntry = useCache ? client.cache.get(requestUrl) : null;
  if (cachedEntry)
    return {
      data: cachedEntry.value,
      stale: true,
      savedAt: cachedEntry.savedAt,
    };
  if (error instanceof ApiError) throw error;
  throw new ApiError(OFFLINE_MESSAGE, { offline: true });
}

/**
 * GET with cache write-through and stale fallback (network failure, timeout or 5xx).
 * @param {ApiClientContext} client - the client
 * @param {string} path - e.g. "/api/events"
 * @param {Record<string, any>} [params] - query parameters
 * @param {{useCache?: boolean, headers?: Record<string, string>}} [options] -
 *   useCache false: never cache or fall back; headers: extra request headers
 * @returns {Promise<GetResult>} - the data, and whether it is a stale copy
 * @throws {ApiError} for 4xx responses, or when offline with nothing cached
 */
async function get(client, path, params, { useCache = true, headers } = {}) {
  const requestUrl = buildUrl(client, path, params);
  let response;
  try {
    response = await request(client, "GET", requestUrl, undefined, headers);
  } catch (error) {
    return fallback(client, requestUrl, useCache, error);
  }
  if (response.status >= HTTP_FIRST_SERVER_ERROR)
    return fallback(client, requestUrl, useCache, await errorFrom(response));
  if (!response.ok) throw await errorFrom(response);
  const responseBody = await parse(response);
  const servedFromWorkerCache =
    response.headers?.get?.(STALE_RESPONSE_HEADER_NAME) ===
    STALE_RESPONSE_HEADER_VALUE;
  if (useCache && !servedFromWorkerCache)
    client.cache.set(requestUrl, responseBody);
  return { data: responseBody, stale: servedFromWorkerCache };
}

/**
 * Send a write; writes never fall back to the cache.
 * @param {ApiClientContext} client - the client
 * @param {string} method - e.g. "POST"
 * @param {string} path - e.g. "/api/import/ical"
 * @param {object} body - the JSON body
 * @param {{params?: Record<string, any>, headers?: Record<string, string>}} [options]
 *   - query parameters and extra request headers
 * @returns {Promise<any>} - the decoded response body
 * @throws {ApiError} for non-2xx responses, or when offline
 */
async function send(client, method, path, body, { params, headers } = {}) {
  let response;
  try {
    response = await request(
      client,
      method,
      buildUrl(client, path, params),
      body,
      headers,
    );
  } catch {
    throw new ApiError(OFFLINE_MESSAGE, { offline: true });
  }
  if (!response.ok) throw await errorFrom(response);
  return parse(response);
}

/**
 * A one-time ticket for opening the live notification stream.
 * @typedef {object} StreamTicket
 * @property {string} ticket - pass to notificationStreamUrl; works once
 * @property {number} expiresInSeconds - how long the ticket stays valid
 */

/**
 * The notification endpoints (backend/api/subscriptions.py). Notifications are given
 * only to their account: each request carries a service auth token from that account's
 * own PDS (see serviceAuth.js), and the live stream is opened with a one-time ticket.
 * @param {ApiClientContext} client - the client
 * @returns {object} - notifications, notificationStreamTicket, notificationStreamUrl
 */
function notificationEndpoints(client) {
  return {
    /**
     * An account's notifications (backend/api/subscriptions.py), given only to that
     * account: the request carries a service auth token from its own PDS.
     * @param {string} subscriberId - the subscriber's DID
     * @param {number|null} since - the last notification id seen, or null
     * @param {string} authToken - a fresh service auth token for subscriberId
     * @returns {Promise<GetResult>} - `[Notification]` (never served from cache)
     */
    notifications: (subscriberId, since, authToken) =>
      get(
        client,
        "/api/notifications",
        { subscriberId, since },
        { useCache: false, headers: bearer(authToken) },
      ),
    /**
     * Buy a one-time ticket for the live stream with a service auth token.
     * @param {string} subscriberId - the subscriber's DID
     * @param {string} authToken - a fresh service auth token for subscriberId
     * @returns {Promise<StreamTicket>} - the ticket (a write, so never from cache)
     */
    notificationStreamTicket: (subscriberId, authToken) =>
      send(
        client,
        "POST",
        "/api/notifications/stream-ticket",
        {},
        {
          params: { subscriberId },
          headers: bearer(authToken),
        },
      ),
    /**
     * The live stream's URL, for EventSource.
     * @param {string} subscriberId - the subscriber's DID
     * @param {string} ticket - a one-time ticket from notificationStreamTicket
     * @returns {string} - the URL
     */
    notificationStreamUrl: (subscriberId, ticket) =>
      buildUrl(client, "/api/notifications/stream", { subscriberId, ticket }),
  };
}

/**
 * Create the API client.
 * @param {{baseUrl?: string, fetchImpl?: typeof fetch, cache?: import('./cache.js').Cache,
 *          timeoutMs?: number}} [options] - all optional; fetchImpl and cache are
 *   injected for tests and ?mock mode
 * @returns {object} - one method per backend endpoint (see below)
 */
export function createApi({
  baseUrl = "",
  fetchImpl = (...fetchArguments) => fetch(...fetchArguments),
  cache = createCache(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  /** @type {ApiClientContext} */
  const client = {
    root: baseUrl.replace(/\/$/, ""),
    fetchImpl,
    cache,
    timeoutMs,
  };
  return {
    /**
     * Whether the backend is up (never answered from the cache).
     * @returns {Promise<GetResult>} - `{ok:true}`
     */
    health: () => get(client, "/api/health", undefined, { useCache: false }),
    /**
     * The backend's public settings (backend/api/meta.py).
     * @returns {Promise<GetResult>} - `{devMode, jetstreamEnabled, eventNsid, groupNsid,
     *   listenerNsid, notificationsAudience, notificationsMethod}`
     */
    config: () => get(client, "/api/config"),
    /**
     * One page of events matching the filters.
     * @param {{tag?: string[], group?: string, q?: string, before?: string, after?: string,
     *          limit?: number, cursor?: string}} [params] - the filters and the page to read
     * @returns {Promise<GetResult>} - `{events, cursor}`
     */
    listEvents: (params) => get(client, "/api/events", params),
    /**
     * One event with its announcements.
     * @param {string} uri - the event's AT URI
     * @returns {Promise<GetResult>} - EventView & {updates}
     */
    getEvent: (uri) => get(client, "/api/event", { uri }),
    /**
     * Every tag in use, with how many events carry it.
     * @returns {Promise<GetResult>} - `[{value,count}]`
     */
    tags: () => get(client, "/api/tags"),
    /**
     * Every group in use, with how many events belong to it.
     * @returns {Promise<GetResult>} - `[{value,count}]`
     */
    groups: () => get(client, "/api/groups"),
    /**
     * The indexed group records (#17), optionally only one account's (the compose
     * form offers the user's own groups: only those can hold their events).
     * @param {string} [authorDid] - only groups created by this account (DID)
     * @returns {Promise<GetResult>} - `[GroupView]`, ordered by name, each with
     *   eventCount
     */
    listGroupRecords: (authorDid) =>
      get(
        client,
        "/api/groups/records",
        authorDid ? { author: authorDid } : undefined,
      ),
    /**
     * One group record, for the group page.
     * @param {string} uri - the group record's AT URI
     * @returns {Promise<GetResult>} - the GroupView (404 when it is not indexed)
     */
    getGroup: (uri) => get(client, "/api/group", { uri }),
    /**
     * GET any AppView path. For endpoints only a lazily loaded view uses (such as the
     * compose form's place search, views/compose/placeSuggestions.js): the view keeps
     * the path, so its code stays out of the app's first download.
     * @param {string} path - the path, e.g. "/api/places"
     * @param {Record<string, unknown>} [params] - the query string's values
     * @returns {Promise<GetResult>} - the answer, as for the endpoints above
     */
    getJson: (path, params) => get(client, path, params),
    // Subscriptions (#19) are app.communitymap.subscription records on the user's PDS
    // (see records/accountWriter.js and subscriptions/subscriptionStore.js), so there
    // are no subscription endpoints here.
    ...notificationEndpoints(client),
    /**
     * Import the events of an iCal feed.
     * @param {string} icalUrl - the feed's URL
     * @returns {Promise<{imported:number}>} - how many events were imported
     */
    importIcal: (icalUrl) =>
      send(client, "POST", "/api/import/ical", { url: icalUrl }),
    /**
     * Demo mode only: hand the backend a record change as if it came from the network.
     * @param {object} commit - a message shaped like a Jetstream commit (see
     *   records/devWriter.js)
     * @returns {Promise<{ok:true}>} - the backend's acknowledgement
     */
    postDevRecord: (commit) => send(client, "POST", "/api/dev/records", commit),
  };
}
