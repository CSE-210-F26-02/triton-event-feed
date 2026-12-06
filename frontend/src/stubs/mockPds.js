/**
 * TEST INFRASTRUCTURE (permanent): an in-browser fake of a Bluesky account server, so
 * login and subscriptions (#19) can be demoed, and e2e-tested, without a real account.
 * Enabled only with `?mock` in the page URL, alongside stubs/mockApi.js.
 *
 * What it fakes (AT Protocol terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md):
 *   - a PDS (Personal Data Server): the server that stores a user's account ("repo")
 *     and its JSON records, such as their subscriptions;
 *   - handle and DID resolution: turning a username (handle, e.g. you.demo.test) into a
 *     permanent account id (DID) and finding which server stores that account.
 * It answers the same XRPC requests (HTTP calls to /xrpc/<method name>) a real one does,
 * so the login code (src/login/: account-server discovery, @atproto/lex-password-session
 * and the ?mock OAuth stand-in) runs unchanged against it. Request headers are read
 * whether they come as a plain object or as a Headers instance (the library's form).
 *
 * - Any handle logs in with any non-empty password ("app password"); the mock OAuth
 *   sign-in (stubs/mockOAuth.js) uses the same session call behind the scenes.
 * - The fake tokens it issues come from frontend/.env (VITE_MOCK_PDS_*_TOKEN_PREFIX,
 *   read by loadMockConfig in src/config.js): each is the prefix + the user's DID.
 * - Records live in localStorage, so they survive reloads (e.g. "Subscribed ✓" stays).
 * - Every saved or deleted record is reported as a Jetstream-shaped commit (onCommit),
 *   as a real PDS's changes reach Jetstream; mockMode.js hands them to the fake
 *   indexer (stubs/mockIndexer.js), so a saved event shows in the feed.
 * - Only the XRPC calls the app makes are implemented.
 * @module stubs/mockPds
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "../browserStorageKeyPrefix.js";
import {
  PDS_SERVICE_ID_SUFFIX,
  PDS_SERVICE_TYPE,
} from "../login/accountServerDiscovery.js";
import { buildCommit, COMMIT_OPERATIONS } from "../records/devWriter.js";
import {
  buildAtUri,
  generateTimestampRecordKey,
} from "../records/recordIdentifiers.js";
import { getStorage, storageGet, storageSet } from "../util.js";
import {
  HTTP_STATUS,
  LEADING_AT_SIGN,
  MOCK_RECORD_CID,
} from "./stubConstants.js";

/** Origin of the fake PDS (never contacted: every request is answered in-page). */
export const MOCK_PDS_ORIGIN = "https://pds.mock.test";
/** localStorage key holding every mock account's records (its "repo"): "cm:mock-pds". */
export const MOCK_PDS_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}mock-pds`;
/**
 * localStorage key holding each mock account's handle, by DID (for describeRepo):
 * "cm:mock-pds-handles".
 */
export const MOCK_PDS_HANDLES_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}mock-pds-handles`;
/** Page size when listRecords is called without `limit`. */
const DEFAULT_LIST_LIMIT = 50;
/** Where a listRecords page starts when the request has no cursor. */
const FIRST_RECORD_OFFSET = 0;

/** Start of every XRPC request path: /xrpc/<method name>. */
const XRPC_PATH_PREFIX = /^\/xrpc\//;
/** The handle resolver's XRPC method, answered whatever host it is sent to. */
const RESOLVE_HANDLE_PATH_SUFFIX = "/com.atproto.identity.resolveHandle";
/**
 * Host of the PLC directory, which serves did:plc DID documents
 * (VITE_ATPROTO_PLC_DIRECTORY_URL in frontend/.env.example).
 */
const PLC_DIRECTORY_HOSTNAME = "plc.directory";
/** Start of the stand-in service auth tokens (the ?mock API never checks them). */
const MOCK_SERVICE_AUTH_TOKEN_PREFIX = "mock-service-auth";
/** Separates the parts of a stand-in service auth token. */
const SERVICE_AUTH_TOKEN_SEPARATOR = ":";

/** The XRPC error names the fake PDS answers with, as a real PDS names them. */
const XRPC_ERRORS = Object.freeze({
  AUTHENTICATION_REQUIRED: "AuthenticationRequired",
  INVALID_TOKEN: "InvalidToken",
  REPO_NOT_FOUND: "RepoNotFound",
  METHOD_NOT_IMPLEMENTED: "MethodNotImplemented",
});

/**
 * Deterministic fake DID for a handle, e.g. "you.demo.test" → "did:plc:mock-you-demo-test".
 * @param {string} handle - the account's username
 * @returns {string} - the fake did:plc id for it
 */
export const mockDidForHandle = (handle) =>
  `did:plc:mock-${String(handle)
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")}`;

/** HTTP Authorization scheme used by the atproto client. */
const BEARER_PREFIX = "Bearer ";

/** Name of the request header carrying the login token (case-insensitive). */
const AUTHORIZATION_HEADER = "Authorization";

/**
 * The Authorization header of a request, whether its headers are a plain object (the
 * app's own requests) or a Headers instance (@atproto/lex-password-session's).
 * @param {RequestInit} [requestInit] - the request
 * @returns {string} - the header's value, "" when absent
 */
export function authorizationHeaderOf(requestInit) {
  try {
    return new Headers(requestInit?.headers).get(AUTHORIZATION_HEADER) ?? "";
  } catch {
    return "";
  }
}

/**
 * The bearer token a request carries.
 * @param {RequestInit} [requestInit] - the request
 * @returns {string|null} - the token, or null when there is no Bearer header
 */
function bearerTokenOf(requestInit) {
  const header = authorizationHeaderOf(requestInit);
  return header.startsWith(BEARER_PREFIX)
    ? header.slice(BEARER_PREFIX.length)
    : null;
}

/**
 * Issues and checks the mock PDS's fake tokens (prefix + DID).
 * @param {{accessTokenPrefix: string, refreshTokenPrefix: string}} prefixes - the
 *   token prefixes from .env (loadMockConfig)
 * @returns {{sessionFor: (accountDid: string) => object,
 *   isAccessFor: (requestInit: RequestInit, repoDid: string) => boolean,
 *   didFromRefresh: (requestInit: RequestInit) => (string|null)}} - the issuer
 * @throws {TypeError} when a prefix is missing
 */
export function createTokenIssuer(prefixes) {
  const { accessTokenPrefix, refreshTokenPrefix } = prefixes ?? {};
  if (!accessTokenPrefix || !refreshTokenPrefix)
    throw new TypeError(
      "Mock PDS needs accessTokenPrefix and refreshTokenPrefix (see loadMockConfig)",
    );
  return {
    /**
     * Tokens for a new or refreshed session.
     * @param {string} accountDid - the account
     * @returns {{did: string, accessJwt: string, refreshJwt: string}} - its tokens
     */
    sessionFor: (accountDid) => ({
      did: accountDid,
      accessJwt: `${accessTokenPrefix}${accountDid}`,
      refreshJwt: `${refreshTokenPrefix}${accountDid}`,
    }),
    /**
     * Check a request carries the access token of an account.
     * @param {RequestInit} requestInit - the request
     * @param {string} repoDid - the account it writes to
     * @returns {boolean} - true when the request carries that account's access token
     */
    isAccessFor: (requestInit, repoDid) =>
      Boolean(repoDid) &&
      bearerTokenOf(requestInit) === `${accessTokenPrefix}${repoDid}`,
    /**
     * The account a refresh token belongs to.
     * @param {RequestInit} requestInit - the refreshSession request
     * @returns {string|null} - the DID inside the refresh token, or null when it is
     *   not one of ours
     */
    didFromRefresh(requestInit) {
      const token = bearerTokenOf(requestInit);
      if (!token?.startsWith(refreshTokenPrefix)) return null;
      return token.slice(refreshTokenPrefix.length) || null;
    },
  };
}

/**
 * JSON Response understood by the atproto client.
 * @param {any} body - the reply's JSON content
 * @param {number} [status] - HTTP status (default 200)
 * @returns {Response} - the response
 */
const respond = (body, status = HTTP_STATUS.OK) =>
  new Response(JSON.stringify(body ?? {}), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Error Response shaped like a real PDS's: {error: name, message: explanation}.
 * @param {number} status - HTTP status
 * @param {string} error - machine-readable error name, e.g. "AuthenticationRequired"
 * @param {string} message - human-readable explanation
 * @returns {Response} - the error response
 */
const xrpcError = (status, error, message) =>
  respond({ error, message }, status);

/**
 * Read / write every mock account's records, saved in localStorage as
 * {[account DID]: {[record type NSID]: {[record key]: {cid, value}}}}.
 * @param {Storage|null} storage - where the records are saved
 * @returns {{collection: Function, put: Function, remove: Function}} - the store:
 *   read one record type of an account, save a record, delete a record
 */
function createRepoStore(storage) {
  const read = () => {
    try {
      return JSON.parse(storageGet(storage, MOCK_PDS_STORAGE_KEY) || "{}");
    } catch {
      return {};
    }
  };
  const write = (repos) =>
    storageSet(storage, MOCK_PDS_STORAGE_KEY, JSON.stringify(repos));
  return {
    collection(repoDid, collection) {
      return read()[repoDid]?.[collection] ?? {};
    },
    put(repoDid, collection, recordKey, entry) {
      const repos = read();
      repos[repoDid] ??= {};
      repos[repoDid][collection] ??= {};
      repos[repoDid][collection][recordKey] = entry;
      write(repos);
    },
    remove(repoDid, collection, recordKey) {
      const repos = read();
      delete repos[repoDid]?.[collection]?.[recordKey];
      write(repos);
    },
  };
}

/**
 * Remember each account's handle (username), so describeRepo can answer it.
 * @param {Storage|null} storage - where the handles are saved
 * @returns {{remember(accountDid: string, handle: string): void,
 *   handleOf(accountDid: string): (string|null)}} - the handle book
 */
function createHandleBook(storage) {
  const read = () => {
    try {
      return JSON.parse(
        storageGet(storage, MOCK_PDS_HANDLES_STORAGE_KEY) || "{}",
      );
    } catch {
      return {};
    }
  };
  return {
    remember(accountDid, handle) {
      storageSet(
        storage,
        MOCK_PDS_HANDLES_STORAGE_KEY,
        JSON.stringify({ ...read(), [accountDid]: handle }),
      );
    },
    handleOf: (accountDid) => read()[accountDid] ?? null,
  };
}

/**
 * Parse a request body as JSON (empty object when absent or malformed).
 * @param {RequestInit} [requestInit] - the request
 * @returns {object} - the decoded body
 */
function bodyOf(requestInit) {
  try {
    return JSON.parse(requestInit?.body || "{}");
  } catch {
    return {};
  }
}

/**
 * The 401 a real PDS answers a request without a valid login with.
 * @param {string} message - human-readable explanation
 * @returns {Response} - the error response
 */
const authenticationRequired = (message) =>
  xrpcError(
    HTTP_STATUS.UNAUTHORIZED,
    XRPC_ERRORS.AUTHENTICATION_REQUIRED,
    message,
  );

/**
 * Answer com.atproto.server.getServiceAuth with a token stand-in: the ?mock API never
 * checks it (stubs/mockApi.js), so it only has to be a non-empty string tied to the
 * logged-in account and the method it is for.
 * @param {URL} url - the request URL (?lxm= names the method the token is for)
 * @param {RequestInit} [requestInit] - the request, carrying the access token
 * @returns {Response} - {token}, or a 401 when the request is not logged in
 */
function serviceAuthResponse(url, requestInit) {
  const accessToken = bearerTokenOf(requestInit);
  if (!accessToken) return authenticationRequired("Log in first");
  return respond({
    token: [
      MOCK_SERVICE_AUTH_TOKEN_PREFIX,
      url.searchParams.get("lxm"),
      accessToken,
    ].join(SERVICE_AUTH_TOKEN_SEPARATOR),
  });
}

/**
 * Session handlers: createSession / refreshSession / deleteSession, plus describeRepo
 * (an account's handle for its DID) and getServiceAuth.
 * @param {ReturnType<typeof createTokenIssuer>} tokens - issues the fake tokens
 * @param {ReturnType<typeof createHandleBook>} handles - every account's handle
 * @returns {Record<string, (url: URL, init?: RequestInit) => Response>} - by method
 */
function sessionHandlers(tokens, handles) {
  return {
    "com.atproto.server.createSession": (_url, requestInit) => {
      const { identifier, password } = bodyOf(requestInit);
      if (!identifier || !password)
        return authenticationRequired("Invalid password");
      const handle = String(identifier).replace(LEADING_AT_SIGN, "");
      const accountDid = mockDidForHandle(handle);
      handles.remember(accountDid, handle);
      return respond({ ...tokens.sessionFor(accountDid), handle });
    },
    "com.atproto.server.getServiceAuth": serviceAuthResponse,
    "com.atproto.repo.describeRepo": (url) => {
      const repoDid = url.searchParams.get("repo");
      const handle = handles.handleOf(repoDid);
      return handle
        ? respond({ did: repoDid, handle })
        : xrpcError(
            HTTP_STATUS.BAD_REQUEST,
            XRPC_ERRORS.REPO_NOT_FOUND,
            `Mock PDS: no account ${repoDid}`,
          );
    },
    "com.atproto.server.refreshSession": (_url, requestInit) => {
      const refreshedDid = tokens.didFromRefresh(requestInit);
      if (!refreshedDid)
        return xrpcError(
          HTTP_STATUS.UNAUTHORIZED,
          XRPC_ERRORS.INVALID_TOKEN,
          "Bad refresh token",
        );
      // Like a real PDS: the handle is part of the reply (the lexicon requires it).
      const handle = handles.handleOf(refreshedDid);
      return respond({ ...tokens.sessionFor(refreshedDid), handle });
    },
    "com.atproto.server.deleteSession": () => respond({}),
  };
}

/**
 * Record handlers (save new, replace, delete, list): createRecord / putRecord /
 * deleteRecord / listRecords. Each change is published as a commit afterwards.
 * @param {ReturnType<typeof createRepoStore>} store - every account's records
 * @param {ReturnType<typeof createTokenIssuer>} tokens - checks the access tokens
 * @param {(commitFields: object) => void} publish - reports one record change (the
 *   fields of devWriter's buildCommit)
 * @returns {Record<string, (url: URL, init?: RequestInit) => Response>} - by method
 */
function repoHandlers(store, tokens, publish) {
  const write = (requestInit, chooseRecordKey) => {
    const {
      repo,
      collection,
      record,
      rkey: requestedRecordKey,
    } = bodyOf(requestInit);
    if (!tokens.isAccessFor(requestInit, repo))
      return authenticationRequired("Bad token");
    const key = chooseRecordKey(requestedRecordKey);
    // Jetstream calls the first write of a record key a create, later ones updates.
    const operation = store.collection(repo, collection)[key]
      ? COMMIT_OPERATIONS.update
      : COMMIT_OPERATIONS.create;
    store.put(repo, collection, key, { cid: MOCK_RECORD_CID, value: record });
    publish({
      did: repo,
      operation,
      collection,
      rkey: key,
      record,
      cid: MOCK_RECORD_CID,
    });
    return respond({
      uri: buildAtUri(repo, collection, key),
      cid: MOCK_RECORD_CID,
    });
  };
  return {
    "com.atproto.repo.createRecord": (_url, requestInit) =>
      write(requestInit, () => generateTimestampRecordKey()),
    "com.atproto.repo.putRecord": (_url, requestInit) =>
      write(requestInit, (requestedRecordKey) => requestedRecordKey),
    "com.atproto.repo.deleteRecord": (_url, requestInit) => {
      const { repo, collection, rkey: recordKey } = bodyOf(requestInit);
      if (!tokens.isAccessFor(requestInit, repo))
        return authenticationRequired("Bad token");
      store.remove(repo, collection, recordKey);
      publish({
        did: repo,
        operation: COMMIT_OPERATIONS.delete,
        collection,
        rkey: recordKey,
      });
      return respond({});
    },
    "com.atproto.repo.listRecords": (url) => listRecords(store, url),
  };
}

/**
 * com.atproto.repo.listRecords with limit + cursor (the cursor is the next offset).
 * @param {ReturnType<typeof createRepoStore>} store - every account's records
 * @param {URL} url - the request URL (repo, collection, limit, cursor)
 * @returns {Response} - one page of records, with the next cursor if there is one
 */
function listRecords(store, url) {
  const repo = url.searchParams.get("repo");
  const collection = url.searchParams.get("collection");
  const limit = Number(url.searchParams.get("limit")) || DEFAULT_LIST_LIMIT;
  const offset = Number(url.searchParams.get("cursor")) || FIRST_RECORD_OFFSET;
  const allRecords = Object.entries(store.collection(repo, collection)).map(
    ([recordKey, entry]) => ({
      uri: buildAtUri(repo, collection, recordKey),
      cid: entry.cid,
      value: entry.value,
    }),
  );
  const records = allRecords.slice(offset, offset + limit);
  const nextCursor =
    offset + limit < allRecords.length ? String(offset + limit) : undefined;
  return respond({ records, cursor: nextCursor });
}

/**
 * Answer the lookups made before login: username (handle) → account id (DID), and
 * DID → DID document (which names the account's PDS). Real ones are served by other
 * hosts than the PDS (a handle resolver and the PLC directory).
 * @param {URL} url - the request URL
 * @returns {Response|null} - the answer, or null when the request is not a lookup
 */
function resolveIdentity(url) {
  if (url.pathname.endsWith(RESOLVE_HANDLE_PATH_SUFFIX))
    return respond({ did: mockDidForHandle(url.searchParams.get("handle")) });
  if (url.hostname === PLC_DIRECTORY_HOSTNAME) {
    const requestedDid = decodeURIComponent(url.pathname.slice(1));
    return respond({
      id: requestedDid,
      service: [
        {
          id: PDS_SERVICE_ID_SUFFIX,
          type: PDS_SERVICE_TYPE,
          serviceEndpoint: MOCK_PDS_ORIGIN,
        },
      ],
    });
  }
  return null;
}

/**
 * Create a fetch replacement for new AppPasswordLogin({fetchImpl}).
 * @param {{tokens: {accessTokenPrefix: string, refreshTokenPrefix: string},
 *   storage?: Storage|null, onCommit?: (message: object, details: {authorHandle:
 *   string|null}) => void}} options - `tokens` is loadMockConfig(env).pds; `storage`
 *   keeps the records (localStorage by default); `onCommit` hears every record change
 *   as a Jetstream-shaped message, with the account's handle (default: nobody)
 * @returns {(url: string|URL, init?: RequestInit) => Promise<Response>} - the fake
 *   fetch: answers the PDS, handle resolver and PLC directory in-page
 * @throws {TypeError} when the token prefixes are missing
 */
export function createMockPdsFetch({
  tokens,
  storage = getStorage("localStorage"),
  onCommit = () => {},
}) {
  const issuer = createTokenIssuer(tokens);
  const handleBook = createHandleBook(storage);
  const publish = (commitFields) =>
    onCommit(buildCommit(commitFields), {
      authorHandle: handleBook.handleOf(commitFields.did),
    });
  const handlers = {
    ...sessionHandlers(issuer, handleBook),
    ...repoHandlers(createRepoStore(storage), issuer, publish),
  };
  return async (url, requestInit) => {
    const parsed = new URL(url);
    const identity = resolveIdentity(parsed);
    if (identity) return identity;
    const xrpcMethod = parsed.pathname.replace(XRPC_PATH_PREFIX, "");
    const handler =
      parsed.origin === MOCK_PDS_ORIGIN ? handlers[xrpcMethod] : null;
    return handler
      ? handler(parsed, requestInit)
      : xrpcError(
          HTTP_STATUS.NOT_FOUND,
          XRPC_ERRORS.METHOD_NOT_IMPLEMENTED,
          `Mock PDS: ${xrpcMethod}`,
        );
  };
}
