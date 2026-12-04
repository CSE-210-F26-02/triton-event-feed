/**
 * The XRPC wire format: the error a refused request becomes, decoding a reply, and
 * sending an unauthenticated read.
 *
 * Background for newcomers (full glossary:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): on the AT Protocol network
 * each user's data lives in their own account, a "repo", stored on a server they choose,
 * their "PDS" (Personal Data Server, e.g. bsky.social). Every server call is "XRPC": an
 * HTTP request to https://<server>/xrpc/<method name>, answered with JSON. A refused
 * call answers an error status with a JSON body {error: <name>, message: <text>}.
 *
 * Its own folder because it is the layer under two features, so neither has to reach
 * into the other: the login methods (src/login/) send XRPC requests with it, and the
 * record writing code (src/records/) receives the XrpcError a refused write becomes
 * (src/records/eventPublisher.js turns it into a message for the user). Finding an
 * account's PDS lives in src/login/accountServerDiscovery.js.
 * @module xrpc/xrpcRequests
 */

/** Value of the Accept header of every XRPC request: the reply is JSON. */
const JSON_MEDIA_TYPE = "application/json";

/** HTTP method of an XRPC query (a read). */
const QUERY_HTTP_METHOD = "GET";

/** Error from an XRPC call (an AT Protocol HTTP request) that a server refused. */
export class XrpcError extends Error {
  /**
   * Create the error from a refused XRPC response.
   * @param {number} status - HTTP status code
   * @param {string} error - machine-readable error name, e.g. "ExpiredToken"
   * @param {string} [message] - human-readable explanation from the server
   */
  constructor(status, error, message) {
    super(message || error || `XRPC ${status}`);
    this.name = "XrpcError";
    this.status = status;
    this.error = error;
  }
}

/**
 * Turn an error an @atproto library reported for a refused XRPC call (it carries a
 * numeric `status`, an `error` name and a `message`) into this module's XrpcError, so
 * a refused request reads the same whichever code sent it. Any other error (e.g. a
 * network failure) is returned unchanged.
 * @param {unknown} error - what the library threw
 * @returns {unknown} - an XrpcError for a refused call, otherwise the same error
 */
export function asXrpcError(error) {
  if (error instanceof XrpcError) return error;
  const isRefusedCall =
    typeof error?.status === "number" && typeof error?.error === "string";
  return isRefusedCall
    ? new XrpcError(error.status, error.error, error.message)
    : error;
}

/**
 * Read a response body as JSON, treating an empty or unreadable body as {}: an error
 * response's body is optional, and its status alone must still be reported.
 * @param {Response} response - the server's HTTP response
 * @returns {Promise<object>} - the decoded JSON body ({} when empty or not JSON)
 */
async function readJsonBody(response) {
  try {
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/**
 * Decode an XRPC response, turning an error status into an XrpcError. Shared by both
 * login methods, so a refused request reads the same whichever way the user logged in.
 * @param {Response} response - the server's HTTP response
 * @returns {Promise<object>} - the decoded JSON body ({} when empty)
 * @throws {XrpcError} when the server answered with an error status
 */
export async function readXrpcResponse(response) {
  const responseBody = await readJsonBody(response);
  if (!response.ok)
    throw new XrpcError(
      response.status,
      responseBody.error,
      responseBody.message,
    );
  return responseBody;
}

/**
 * Send one unauthenticated XRPC query (a GET: records and identities are public) and
 * decode its JSON reply.
 * @param {typeof fetch} fetchImplementation - the fetch to send with (the ?mock fake
 *   PDS, or a fake in tests)
 * @param {string} url - full URL, e.g.
 *   https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=alice.test
 * @returns {Promise<object>} - the decoded JSON reply
 * @throws {TypeError} when fetchImplementation is not a function or url is empty
 * @throws {XrpcError} when the server answers with an error status
 */
export async function getXrpcJson(fetchImplementation, url) {
  if (typeof fetchImplementation !== "function")
    throw new TypeError("getXrpcJson needs a fetch function");
  if (typeof url !== "string" || !url)
    throw new TypeError("getXrpcJson needs the request URL");
  const response = await fetchImplementation(url, {
    method: QUERY_HTTP_METHOD,
    headers: { Accept: JSON_MEDIA_TYPE },
  });
  return readXrpcResponse(response);
}
