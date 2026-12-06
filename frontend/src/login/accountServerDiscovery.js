/**
 * Find the server (PDS) that stores an account, from the name the user logs in with.
 *
 * An app-password login must open its session on the account's own PDS, but the user
 * only types a handle (e.g. alice.bsky.social). Finding the PDS takes three lookups:
 * handle → DID (ask a handle resolver), DID → DID document (the account's "contact
 * card", from the PLC directory or, for did:web, the account's own domain), and DID
 * document → PDS address. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 *
 * Why this is hand-written: @atproto/lex-password-session (which runs the session
 * itself, see appPasswordLogin.js) does not resolve identities, and the identity
 * resolvers inside @atproto/oauth-client-browser are not a public part of that package.
 * These three lookups are small, tried in turn over the configured resolvers
 * (VITE_ATPROTO_HANDLE_RESOLVER_URLS) and answered by the ?mock fake PDS, which a
 * stricter library resolver would not accept unchanged.
 * @module login/accountServerDiscovery
 */
import { getXrpcJson } from "../xrpc/xrpcRequests.js";

/**
 * "service" id suffix of the PDS entry in a DID document. Exported so the ?mock fake
 * PDS (stubs/mockPds.js) publishes exactly what this module looks for.
 */
export const PDS_SERVICE_ID_SUFFIX = "#atproto_pds";
/** "service" type of the PDS entry in a DID document (exported like the id suffix). */
export const PDS_SERVICE_TYPE = "AtprotoPersonalDataServer";

/** DID prefixes ("methods") and where their documents live. */
const DID_PREFIX = "did:";
const DID_PLC_PREFIX = "did:plc:";
const DID_WEB_PREFIX = "did:web:";

/** Separator of a did:web id's parts (domain, then optional path segments). */
const DID_WEB_PART_SEPARATOR = ":";

/** Where a did:web account without a path publishes its DID document. */
const DID_WEB_WELL_KNOWN_PATH = ".well-known/did.json";

/** File name of a did:web DID document published under a path. */
const DID_WEB_DOCUMENT_FILE_NAME = "did.json";

/** The XRPC query a handle resolver answers. */
const RESOLVE_HANDLE_PATH = "/xrpc/com.atproto.identity.resolveHandle";

/**
 * Message of the error thrown when an account's DID document names no PDS. Exported so
 * the app-password login (loginFailures.js) can tell this failure apart from the others.
 */
export const NO_PDS_IN_DID_DOCUMENT_MESSAGE = "No PDS found in DID document";

/** A handle may be typed with a leading "@" (as Bluesky shows it); it is not part of it. */
const HANDLE_MENTION_PREFIX = /^@/;

/**
 * The path segment before the account in a profile link, as Bluesky (and other AT
 * Protocol apps) write it: https://bsky.app/profile/<handle or DID>.
 */
const PROFILE_PATH_SEGMENT = "profile";

/** The web schemes a pasted profile link can use. */
const PROFILE_LINK_PROTOCOLS = new Set(["https:", "http:"]);

/** Trailing "/" of a service endpoint, dropped so paths can be appended. */
const TRAILING_SLASH = /\/$/;

/**
 * The services the lookups ask.
 * @typedef {object} DiscoveryServices
 * @property {typeof fetch} fetchImpl - the fetch to send with (the ?mock fake PDS, or a
 *   fake in tests)
 * @property {string[]} resolverBases - handle resolver URLs, tried in turn
 * @property {string} plcBase - the PLC directory URL (lists did:plc accounts)
 */

/**
 * The handle or DID in a pasted profile link, e.g. "alice.bsky.social" from
 * "https://bsky.app/profile/alice.bsky.social". People often paste the link to their
 * profile instead of typing their handle; the login libraries would otherwise take the
 * link for the address of an account server, and fail.
 * @param {string} text - what the user typed, already trimmed
 * @returns {string|null} - the account named by the link, or null when the text is not
 *   a profile link (any other URL, such as an account server's, is left to the login)
 */
export function accountFromProfileLink(text) {
  if (!URL.canParse(text)) return null;
  const { protocol, pathname } = new URL(text);
  if (!PROFILE_LINK_PROTOCOLS.has(protocol)) return null;
  const [firstSegment, account] = pathname.split("/").filter(Boolean);
  if (firstSegment !== PROFILE_PATH_SEGMENT || !account) return null;
  return decodeURIComponent(account);
}

/**
 * Clean up what the user typed as their login name: surrounding spaces and a leading
 * "@" are dropped, and a pasted profile link is replaced by the handle or DID in it.
 * @param {unknown} identifier - a handle (e.g. " @alice.bsky.social "), a DID, or a
 *   profile link (e.g. "https://bsky.app/profile/alice.bsky.social")
 * @returns {string} - the cleaned name, "" when nothing usable was typed
 */
export function normalizeLoginIdentifier(identifier) {
  const typedText = String(identifier ?? "").trim();
  const loginName = accountFromProfileLink(typedText) ?? typedText;
  return loginName.replace(HANDLE_MENTION_PREFIX, "");
}

/**
 * Read the address of the user's PDS (the server that stores their account) from their
 * DID document (the account's "contact card").
 * @param {object} didDocument - the decoded DID document (untrusted)
 * @returns {string|null} - the PDS URL without a trailing "/", or null if there is none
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
    ? String(pdsService.serviceEndpoint).replace(TRAILING_SLASH, "")
    : null;
}

/**
 * Where a did:web account publishes its DID document: did:web:<domain> at
 * https://<domain>/.well-known/did.json, did:web:<domain>:<path…> at
 * https://<domain>/<path…>/did.json (each part percent-decoded).
 * @param {string} accountDid - a did:web id, e.g. "did:web:localhost%3A3000:u:bob"
 * @returns {string} - the document's URL
 */
function didWebDocumentUrl(accountDid) {
  const [host, ...pathSegments] = accountDid
    .slice(DID_WEB_PREFIX.length)
    .split(DID_WEB_PART_SEPARATOR)
    .map(decodeURIComponent);
  return pathSegments.length
    ? `https://${host}/${pathSegments.join("/")}/${DID_WEB_DOCUMENT_FILE_NAME}`
    : `https://${host}/${DID_WEB_WELL_KNOWN_PATH}`;
}

/**
 * Where to download an account's DID document. A did:plc:... id is listed in the public
 * PLC directory; a did:web:<domain> id publishes its document on that domain.
 * @param {string} accountDid - the account's permanent id, e.g. "did:plc:ab12cd"
 * @param {string} plcBase - PLC directory URL (VITE_ATPROTO_PLC_DIRECTORY_URL)
 * @returns {string} - the document's URL
 * @throws {TypeError} for a did:plc id without a PLC directory URL
 * @throws {Error} for any other kind of DID
 */
export function didDocumentUrl(accountDid, plcBase) {
  const did = String(accountDid ?? "");
  if (did.startsWith(DID_PLC_PREFIX)) {
    if (typeof plcBase !== "string" || !plcBase)
      throw new TypeError("didDocumentUrl needs the PLC directory URL");
    return `${plcBase}/${did}`;
  }
  if (did.startsWith(DID_WEB_PREFIX)) return didWebDocumentUrl(did);
  throw new Error(`Unsupported DID method: ${did}`);
}

/**
 * Turn a username (handle) into the account's permanent id (DID), trying each
 * configured handle resolver in turn.
 * @param {typeof fetch} fetchImplementation - the fetch to send with
 * @param {string[]} resolverBases - handle resolver URLs
 * @param {string} handle - e.g. "alice.bsky.social"
 * @returns {Promise<string>} - the DID
 * @throws {Error} the last resolver's error when no resolver knows the handle
 */
export async function resolveHandle(
  fetchImplementation,
  resolverBases,
  handle,
) {
  const encodedHandle = encodeURIComponent(handle);
  let lastError;
  for (const resolverBase of resolverBases) {
    try {
      const { did: resolvedDid } = await getXrpcJson(
        fetchImplementation,
        `${resolverBase}${RESOLVE_HANDLE_PATH}?handle=${encodedHandle}`,
      );
      if (resolvedDid) return resolvedDid;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`Could not resolve handle ${handle}`);
}

/**
 * Find the PDS of the account a user logs in as: handle → DID → DID document → PDS.
 * A DID typed directly skips the first lookup.
 * @param {DiscoveryServices} services - the fetch and the services to ask
 * @param {string} loginName - a cleaned handle or DID (see normalizeLoginIdentifier)
 * @returns {Promise<string>} - the PDS URL, without a trailing "/"
 * @throws {TypeError} when loginName is empty
 * @throws {Error|import('../xrpc/xrpcRequests.js').XrpcError} when a lookup fails or the DID
 *   document names no PDS
 */
export async function findAccountPds(services, loginName) {
  if (typeof loginName !== "string" || !loginName)
    throw new TypeError("findAccountPds needs a handle or DID");
  const { fetchImpl, resolverBases, plcBase } = services;
  const accountDid = loginName.startsWith(DID_PREFIX)
    ? loginName
    : await resolveHandle(fetchImpl, resolverBases, loginName);
  const didDocument = await getXrpcJson(
    fetchImpl,
    didDocumentUrl(accountDid, plcBase),
  );
  const pdsUrl = pdsUrlFromDidDocument(didDocument);
  if (!pdsUrl) throw new Error(NO_PDS_IN_DID_DOCUMENT_MESSAGE);
  return pdsUrl;
}
