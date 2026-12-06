/**
 * A fake Bluesky account server for the "Log in with Bluesky" (OAuth) stories.
 *
 * Real OAuth needs a real authorization server, so these stories answer every request
 * the OAuth library makes with Playwright route interception instead. The library code
 * itself (PKCE, PAR, DPoP, token refresh) runs unchanged in the browser; only the
 * servers are fake:
 *   - the handle resolver (VITE_ATPROTO_HANDLE_RESOLVER_URLS) turns the handle into a DID;
 *   - the PLC directory serves the account's DID document, which names its PDS;
 *   - the PDS says which authorization server protects it and answers XRPC calls;
 *   - the authorization server takes the login request (PAR), shows an Approve / Deny
 *     page, and issues and refreshes tokens.
 *   - the PDS also signs service auth tokens (com.atproto.server.getServiceAuth), the
 *     proof our backend needs before it shows the account its notifications.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 */
import { createPrivateKey, randomUUID, sign } from "node:crypto";

/** The fake account that logs in. */
export const OAUTH_ACCOUNT = Object.freeze({
  handle: "oauth-e2e.test",
  // A did:plc id is exactly 24 characters of base32 (a-z, 2-7); the library checks.
  did: "did:plc:oauthtestaccounte2eabcde",
});

/**
 * TEST-ONLY signing key of the fake account (P-256), generated for these stories with the
 * AT Protocol SDK. It protects nothing: the backend only trusts it because the e2e tests
 * register the fake account's DID document through the dev-mode route.
 */
const OAUTH_ACCOUNT_SIGNING_JWK = Object.freeze({
  kty: "EC",
  crv: "P-256",
  x: "a35r8ZgIVwoNMe5YvH4HhK8fcn7uc9AWhEaXpkJg5sc",
  y: "BOOj5FroilXmxFa4l_V8Gz_wtGJUmu8-cGDuZ-70NIA",
  d: "cLqwUBhX4iFCcQ7i96_dHekgWOtW3VGa0IFLSE7AxIY",
});
/** The same key's public half, as a DID document's "Multikey" (multibase, compressed). */
const OAUTH_ACCOUNT_PUBLIC_MULTIKEY =
  "zDnaeXfaUfZEdLY4kxq6oCzCfpwRruwrCYwvCAeg8mzK8XTLr";
/** Lifetime of a service auth token, like a real PDS's default. */
const SERVICE_AUTH_LIFETIME_SECONDS = 60;
/** The order of the P-256 curve; signatures must use the "low-S" half (atproto rule). */
const P256_ORDER =
  0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const SIGNATURE_HALF_BYTES = 32;

/** First handle resolver in frontend/.env.example (VITE_ATPROTO_HANDLE_RESOLVER_URLS). */
const HANDLE_RESOLVER_URL = "https://public.api.bsky.app";
/** VITE_ATPROTO_PLC_DIRECTORY_URL in frontend/.env.example. */
const PLC_DIRECTORY_URL = "https://plc.directory";
const PDS_URL = "https://pds.oauth.test";
const AUTH_SERVER_URL = "https://auth.oauth.test";

/** Every URL the fake servers answer. */
const FAKE_SERVER_PATTERN =
  /^https:\/\/(public\.api\.bsky\.app|plc\.directory|pds\.oauth\.test|auth\.oauth\.test)\//;

/** Seconds an issued access token is valid for. */
const ACCESS_TOKEN_LIFETIME_SECONDS = 3600;

/** The token response field naming the logged-in account (OAuth's "subject"). */
const TOKEN_SUBJECT_FIELD = "sub";

/** What the PDS answers when a request carries an expired access token. */
const INVALID_TOKEN_CHALLENGE =
  'DPoP error="invalid_token", error_description="Token expired"';

/** Lets the app (on APP_ORIGIN, see ../appOrigin.js) call the fake servers from the browser. */
const CORS_HEADERS = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, DPoP, Content-Type, Accept",
  "Access-Control-Expose-Headers": "DPoP-Nonce, WWW-Authenticate",
});

/** The authorization server's metadata (RFC 8414), as a real PDS publishes it. */
const AUTH_SERVER_METADATA = Object.freeze({
  issuer: AUTH_SERVER_URL,
  authorization_endpoint: `${AUTH_SERVER_URL}/oauth/authorize`,
  token_endpoint: `${AUTH_SERVER_URL}/oauth/token`,
  pushed_authorization_request_endpoint: `${AUTH_SERVER_URL}/oauth/par`,
  revocation_endpoint: `${AUTH_SERVER_URL}/oauth/revoke`,
  require_pushed_authorization_requests: true,
  response_types_supported: ["code"],
  response_modes_supported: ["query", "fragment"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  token_endpoint_auth_signing_alg_values_supported: ["ES256"],
  dpop_signing_alg_values_supported: ["ES256"],
  scopes_supported: ["atproto"],
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true,
  protected_resources: [PDS_URL],
});

/** The account's DID document: its handle, its signing key and the address of its PDS. */
export const OAUTH_ACCOUNT_DID_DOCUMENT = Object.freeze({
  "@context": ["https://www.w3.org/ns/did/v1"],
  id: OAUTH_ACCOUNT.did,
  alsoKnownAs: [`at://${OAUTH_ACCOUNT.handle}`],
  verificationMethod: [
    {
      id: `${OAUTH_ACCOUNT.did}#atproto`,
      type: "Multikey",
      controller: OAUTH_ACCOUNT.did,
      publicKeyMultibase: OAUTH_ACCOUNT_PUBLIC_MULTIKEY,
    },
  ],
  service: [
    {
      id: "#atproto_pds",
      type: "AtprotoPersonalDataServer",
      serviceEndpoint: PDS_URL,
    },
  ],
});

/**
 * base64url text of a buffer or a JSON value (the JWT encoding).
 * @param {Buffer|object} value - bytes, or a JSON value to encode
 * @returns {string} - the base64url text
 */
const base64url = (value) =>
  (Buffer.isBuffer(value)
    ? value
    : Buffer.from(JSON.stringify(value))
  ).toString("base64url");

/**
 * Replace a high-S ECDSA signature by its low-S twin, which AT Protocol requires.
 * @param {Buffer} signature - r || s, 32 bytes each
 * @returns {Buffer} - r || min(s, order - s)
 */
function lowS(signature) {
  const signatureSComponent = BigInt(
    `0x${signature.subarray(SIGNATURE_HALF_BYTES).toString("hex")}`,
  );
  if (signatureSComponent <= P256_ORDER / 2n) return signature;
  const lowerS = (P256_ORDER - signatureSComponent)
    .toString(16)
    .padStart(SIGNATURE_HALF_BYTES * 2, "0");
  return Buffer.concat([
    signature.subarray(0, SIGNATURE_HALF_BYTES),
    Buffer.from(lowerS, "hex"),
  ]);
}

/**
 * A service auth token for the fake account, signed exactly like a real PDS signs one.
 * @param {URLSearchParams} params - the getServiceAuth query: aud (who the token is for)
 *   and lxm (the one method it may be used for)
 * @returns {string} - the signed JWT
 */
function serviceAuthToken(params) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const claims = {
    iss: OAUTH_ACCOUNT.did,
    aud: params.get("aud"),
    lxm: params.get("lxm"),
    iat: issuedAt,
    exp: issuedAt + SERVICE_AUTH_LIFETIME_SECONDS,
    jti: randomUUID(),
  };
  const signingInput = `${base64url({ typ: "JWT", alg: "ES256" })}.${base64url(claims)}`;
  const key = createPrivateKey({
    key: OAUTH_ACCOUNT_SIGNING_JWK,
    format: "jwk",
  });
  const signature = sign("sha256", Buffer.from(signingInput), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${base64url(lowS(signature))}`;
}

/**
 * Answer a request with JSON (plus the CORS headers).
 * @param {import('@playwright/test').Route} route - the intercepted request
 * @param {object} body - the JSON response body
 * @param {{status?: number, headers?: object}} [options] - the HTTP status (default
 *   200) and any headers to add to the CORS ones
 * @returns {Promise<void>} - resolves once Playwright has sent the response
 */
const fulfillJson = (route, body, { status = 200, headers = {} } = {}) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { ...CORS_HEADERS, ...headers },
    body: JSON.stringify(body),
  });

/**
 * Escape text for use inside a double-quoted HTML attribute.
 * @param {string} text - the raw attribute value
 * @returns {string} - the value with &, " and < escaped
 */
const escapeAttribute = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");

/**
 * The Approve / Deny page of the authorization server. Each button sends the browser
 * back to the app's redirect URI with the OAuth response, as a real PDS would.
 * @param {URLSearchParams} pushedRequest - the login request the app pushed (PAR)
 * @returns {string} - the page's HTML
 */
function consentPage(pushedRequest) {
  const redirectUri = pushedRequest.get("redirect_uri");
  const separator = pushedRequest.get("response_mode") === "query" ? "?" : "#";
  const respond = (params) =>
    `${redirectUri}${separator}${new URLSearchParams({
      state: pushedRequest.get("state"),
      iss: AUTH_SERVER_URL,
      ...params,
    })}`;
  const approveUrl = respond({ code: "authorization-code-1" });
  const denyUrl = respond({
    error: "access_denied",
    error_description: "The user denied access",
  });
  return `<!doctype html><title>Authorize</title>
    <h1>Allow Triton Event Feed to access ${OAUTH_ACCOUNT.handle}?</h1>
    <button data-href="${escapeAttribute(approveUrl)}">Approve</button>
    <button data-href="${escapeAttribute(denyUrl)}">Deny</button>
    <script>
      for (const button of document.querySelectorAll('button[data-href]'))
        button.addEventListener('click', () => location.assign(button.dataset.href));
    </script>`;
}

/**
 * Answer the lookups the app makes before login: the handle's DID, the DID document
 * (which names the PDS), the PDS's authorization server, and that server's metadata.
 * @param {import('@playwright/test').BrowserContext} context - the browser context
 * @returns {Promise<void>} - resolves once every route is installed
 */
async function routeAccountDiscovery(context) {
  await context.route(
    `${HANDLE_RESOLVER_URL}/xrpc/com.atproto.identity.resolveHandle*`,
    (route) => fulfillJson(route, { did: OAUTH_ACCOUNT.did }),
  );
  // The library URL-encodes the DID (did%3Aplc%3A...), so match the decoded path.
  const isAccountDidDocument = (url) =>
    url.origin === PLC_DIRECTORY_URL &&
    decodeURIComponent(url.pathname) === `/${OAUTH_ACCOUNT.did}`;
  await context.route(isAccountDidDocument, (route) =>
    fulfillJson(route, OAUTH_ACCOUNT_DID_DOCUMENT),
  );
  await context.route(
    `${PDS_URL}/.well-known/oauth-protected-resource`,
    (route) =>
      fulfillJson(route, {
        resource: PDS_URL,
        authorization_servers: [AUTH_SERVER_URL],
      }),
  );
  await context.route(
    `${AUTH_SERVER_URL}/.well-known/oauth-authorization-server`,
    (route) => fulfillJson(route, AUTH_SERVER_METADATA),
  );
}

/**
 * Answer the token endpoint: record the grant type and issue a fresh token pair.
 * @param {import('@playwright/test').Route} route - the token request
 * @param {object} serverState - what the fake servers share (see installMockOAuthServer)
 * @returns {Promise<void>} - resolves once the tokens are sent
 */
function answerTokenRequest(route, serverState) {
  const grantType = new URLSearchParams(route.request().postData() ?? "").get(
    "grant_type",
  );
  serverState.seen.tokenGrants.push(grantType);
  serverState.issuedTokenCount += 1;
  return fulfillJson(route, {
    access_token: `access-token-${serverState.issuedTokenCount}`,
    refresh_token: `refresh-token-${serverState.issuedTokenCount}`,
    token_type: "DPoP",
    expires_in: ACCESS_TOKEN_LIFETIME_SECONDS,
    scope: serverState.pushedRequest?.get("scope") ?? "atproto",
    // The OAuth token response names the account in a field the spec calls "sub"
    // (a word the naming rules refuse as an identifier).
    [TOKEN_SUBJECT_FIELD]: OAUTH_ACCOUNT.did,
  });
}

/**
 * Answer the authorization server's login endpoints: the pushed request (PAR), the
 * consent page, the token endpoint and token revocation.
 * @param {import('@playwright/test').BrowserContext} context - the browser context
 * @param {object} serverState - what the fake servers share (see installMockOAuthServer)
 * @returns {Promise<void>} - resolves once every route is installed
 */
async function routeAuthorizationServer(context, serverState) {
  await context.route(`${AUTH_SERVER_URL}/oauth/par`, (route) => {
    serverState.pushedRequest = new URLSearchParams(
      route.request().postData() ?? "",
    );
    return fulfillJson(
      route,
      { request_uri: "urn:ietf:params:oauth:request_uri:e2e", expires_in: 300 },
      { status: 201 },
    );
  });
  await context.route(`${AUTH_SERVER_URL}/oauth/authorize*`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: consentPage(serverState.pushedRequest),
    }),
  );
  await context.route(`${AUTH_SERVER_URL}/oauth/token`, (route) =>
    answerTokenRequest(route, serverState),
  );
  await context.route(`${AUTH_SERVER_URL}/oauth/revoke`, (route) =>
    fulfillJson(route, {}),
  );
}

/**
 * Answer the PDS's read-only XRPC methods, if the call is one of them.
 * @param {import('@playwright/test').Route} route - the XRPC call
 * @param {URL} url - the call's URL
 * @returns {Promise<void>|null} - the response, or null when the call is a write
 */
function answerPdsReadCall(route, url) {
  const method = url.pathname.replace("/xrpc/", "");
  if (method === "com.atproto.server.getServiceAuth")
    return fulfillJson(route, { token: serviceAuthToken(url.searchParams) });
  if (method === "com.atproto.repo.describeRepo")
    return fulfillJson(route, {
      did: OAUTH_ACCOUNT.did,
      handle: OAUTH_ACCOUNT.handle,
    });
  if (method === "com.atproto.repo.listRecords")
    return fulfillJson(route, { records: [] });
  // The header reads the profile record for the avatar; this account has none.
  if (method === "com.atproto.repo.getRecord")
    return fulfillJson(
      route,
      { error: "RecordNotFound", message: "Could not locate record" },
      { status: 400 },
    );
  return null;
}

/**
 * Save a record write in the fake PDS and answer with the address it gave the record.
 * @param {import('@playwright/test').Route} route - the write call
 * @param {object} serverState - what the fake servers share (see installMockOAuthServer)
 * @returns {Promise<void>} - resolves once the response is sent
 */
function answerPdsWrite(route, serverState) {
  const { seen } = serverState;
  const body = JSON.parse(route.request().postData() ?? "{}");
  seen.recordWrites.push(body);
  const rkey = body.rkey ?? `3kwrite${seen.recordWrites.length}`;
  const uri = `at://${OAUTH_ACCOUNT.did}/${body.collection}/${rkey}`;
  seen.createdRecords.push({
    uri,
    collection: body.collection,
    rkey,
    record: body.record,
  });
  return fulfillJson(route, {
    uri,
    cid: "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy",
  });
}

/**
 * Answer one XRPC call to the fake PDS. With `expireFirstWrite`, the first record
 * write is refused as "token expired", so the app must refresh and retry.
 * @param {import('@playwright/test').Route} route - the XRPC call
 * @param {object} serverState - what the fake servers share (see installMockOAuthServer)
 * @returns {Promise<void>} - resolves once the response is sent
 */
function answerPdsCall(route, serverState) {
  const url = new URL(route.request().url());
  const readResponse = answerPdsReadCall(route, url);
  if (readResponse !== null) return readResponse;
  if (serverState.expireFirstWrite && !serverState.writeRejected) {
    serverState.writeRejected = true;
    return fulfillJson(
      route,
      { error: "invalid_token", message: "Token expired" },
      {
        status: 401,
        headers: { "WWW-Authenticate": INVALID_TOKEN_CHALLENGE },
      },
    );
  }
  return answerPdsWrite(route, serverState);
}

/**
 * Install the fake servers on a browser context.
 * @param {import('@playwright/test').BrowserContext} context - the browser context
 * @param {{expireFirstWrite?: boolean}} [options] - `expireFirstWrite` makes the PDS
 *   reject the first record write as "token expired", so the app must refresh
 * @returns {Promise<{tokenGrants: string[], recordWrites: object[],
 *   createdRecords: {uri: string, collection: string, rkey: string, record: object}[]}>}
 *   - what the fake servers saw: each token request's grant_type, each record write's
 *   body, and each record the PDS reports as saved (with the address it gave it)
 */
export async function installMockOAuthServer(
  context,
  { expireFirstWrite = false } = {},
) {
  const serverState = {
    seen: { tokenGrants: [], recordWrites: [], createdRecords: [] },
    pushedRequest: null,
    issuedTokenCount: 0,
    writeRejected: false,
    expireFirstWrite,
  };
  await routeAccountDiscovery(context);
  await routeAuthorizationServer(context, serverState);
  await context.route(`${PDS_URL}/xrpc/**`, (route) =>
    answerPdsCall(route, serverState),
  );
  // CORS preflights, for every fake server. Playwright tries the most recently added
  // route first, so this must come last to answer preflights before the handlers above.
  await context.route(FAKE_SERVER_PATTERN, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: CORS_HEADERS })
      : route.fallback(),
  );
  return serverState.seen;
}
