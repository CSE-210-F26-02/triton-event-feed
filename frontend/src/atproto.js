/**
 * AT Protocol HTTP helpers shared by every login method: sending XRPC requests and
 * finding an account's server.
 *
 * Background for newcomers (full glossary:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): on the AT Protocol network
 * each user's data lives in their own account, a "repo", stored on a server they choose,
 * their "PDS" (Personal Data Server, e.g. bsky.social). Every server call is "XRPC": an
 * HTTP request to https://<server>/xrpc/<method name>. Finding a user's PDS takes three
 * steps: handle → DID (ask a handle resolver), DID → DID document (the account's
 * "contact card"), DID document → PDS address.
 *
 * The login methods themselves live in src/login/ (LoginMethod and its subclasses).
 * @module atproto
 */
/** "service" id suffix and type of the PDS entry in a DID document. */
const PDS_SERVICE_ID_SUFFIX = "#atproto_pds";
const PDS_SERVICE_TYPE = "AtprotoPersonalDataServer";

/** DID prefixes ("methods") and where their documents live. */
const DID_PLC_PREFIX = "did:plc:";
const DID_WEB_PREFIX = "did:web:";

/** @typedef {import('./repoRecords.js').ListedRecord} ListedRecord */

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
 * Decode an XRPC response, turning an error status into an XrpcError. Shared by both
 * writers, so a refused write reads the same whichever way the user logged in.
 * @param {Response} response - the server's HTTP response
 * @returns {Promise<object>} - the decoded JSON body ({} when empty)
 * @throws {XrpcError} when the server answered with an error status
 */
export async function readXrpcResponse(response) {
  const responseBody = await response
    .text()
    .then((text) => (text ? JSON.parse(text) : {}))
    .catch(() => ({}));
  if (!response.ok)
    throw new XrpcError(
      response.status,
      responseBody.error,
      responseBody.message,
    );
  return responseBody;
}

/**
 * Read the address of the user's PDS (the server that stores their account) from their
 * DID document (the account's "contact card").
 * @param {object} didDocument the decoded DID document (untrusted)
 * @returns {string|null} the PDS URL without a trailing "/", or null if there is none
 */
export function pdsUrlFromDidDocument(didDocument) {
  const services = Array.isArray(didDocument?.service)
    ? didDocument.service
    : [];
  const pdsService = services.find(
    (service) =>
      typeof service?.id === "string" &&
      service.id.endsWith(PDS_SERVICE_ID_SUFFIX) &&
      service.type === PDS_SERVICE_TYPE,
  );
  return pdsService?.serviceEndpoint
    ? String(pdsService.serviceEndpoint).replace(/\/$/, "")
    : null;
}

/**
 * Where to download an account's DID document. A did:plc:... id is listed in the public
 * PLC directory; a did:web:<domain> id publishes its document on that domain.
 * @param {string} accountDid the account's permanent id, e.g. "did:plc:ab12cd"
 * @param {string} plcBase PLC directory URL (VITE_ATPROTO_PLC_DIRECTORY_URL)
 * @returns {string} the document's URL
 * @throws {Error} for any other kind of DID
 */
export function didDocumentUrl(accountDid, plcBase) {
  if (accountDid.startsWith(DID_PLC_PREFIX)) {
    if (typeof plcBase !== "string" || !plcBase)
      throw new TypeError("didDocumentUrl needs the PLC directory URL");
    return `${plcBase}/${accountDid}`;
  }
  if (accountDid.startsWith(DID_WEB_PREFIX)) {
    const [host, ...path] = accountDid
      .slice(DID_WEB_PREFIX.length)
      .split(":")
      .map(decodeURIComponent);
    return path.length
      ? `https://${host}/${path.join("/")}/did.json`
      : `https://${host}/.well-known/did.json`;
  }
  throw new Error(`Unsupported DID method: ${accountDid}`);
}

/**
 * Send one XRPC (AT Protocol HTTP) request.
 * @param {typeof fetch} fetchImpl - the fetch to send with (injected for tests)
 * @param {string} url full URL, e.g. https://bsky.social/xrpc/com.atproto.server.createSession
 * @param {{method?: string, body?: object, token?: string}} [options] `token` is sent
 *   as the "Authorization: Bearer" login token
 * @returns {Promise<object>} the decoded JSON reply
 * @throws {XrpcError} when the server answers with an error status
 */
export async function sendXrpc(
  fetchImpl,
  url,
  { method = "GET", body, token } = {},
) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readXrpcResponse(response);
}

/**
 * Turn a username (handle) into the account's permanent id (DID), trying each
 * configured handle resolver in turn.
 * @param {typeof fetch} fetchImpl - the fetch to send with (injected for tests)
 * @param {string[]} resolverBases handle resolver URLs
 * @param {string} handle e.g. "alice.bsky.social"
 * @returns {Promise<string>} the DID
 * @throws {Error} when no resolver knows the handle
 */
export async function resolveHandle(fetchImpl, resolverBases, handle) {
  let lastError;
  for (const base of resolverBases) {
    try {
      const encodedHandle = encodeURIComponent(handle);
      const { did: resolvedDid } = await sendXrpc(
        fetchImpl,
        `${base}/xrpc/com.atproto.identity.resolveHandle?handle=${encodedHandle}`,
      );
      if (resolvedDid) return resolvedDid;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`Could not resolve handle ${handle}`);
}
