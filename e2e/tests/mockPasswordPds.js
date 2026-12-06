/**
 * A fake Bluesky account server for the app-password login stories (#3).
 *
 * The app's real AppPasswordLogin code runs in the browser; only the servers it talks
 * to are fake, answered with Playwright route interception so no test ever reaches a
 * real Bluesky account:
 *   - both handle resolvers in frontend/.env.example turn the test handle into a DID
 *     (any other handle is "Unable to resolve handle");
 *   - the PLC directory serves the account's DID document, which names its PDS;
 *   - the PDS checks the app password in createSession and answers the few XRPC calls
 *     the app makes once logged in.
 * Unlike the `?mock` demo PDS (frontend/src/stubs/mockPds.js), which takes any
 * password, this one refuses a wrong app password and can be switched off, so the
 * failure messages can be checked too.
 *
 * The login stories run against the real local PDS (localPds/) where it runs; this
 * fake stands in for it on Windows, where it does not (see passwordAccount.js).
 */

/** The seeded test account. Its app password is test-only and unlocks nothing real. */
export const PASSWORD_ACCOUNT = Object.freeze({
  handle: "password-e2e.test",
  // A did:plc id is exactly 24 characters of base32 (a-z, 2-7).
  did: "did:plc:passwordtestaccounte2eab",
  appPassword: "e2e1-test-pass-word",
  avatarCid: "bafkreie2eavatarpasswordaccount",
});

/** The account's profile picture: a 1×1 PNG. */
const AVATAR_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** The account's profile record (app.bsky.actor.profile/self), naming its avatar. */
const PROFILE_RECORD = Object.freeze({
  uri: `at://${PASSWORD_ACCOUNT.did}/app.bsky.actor.profile/self`,
  value: {
    $type: "app.bsky.actor.profile",
    avatar: {
      $type: "blob",
      ref: { $link: PASSWORD_ACCOUNT.avatarCid },
      mimeType: "image/png",
      size: AVATAR_PNG.length,
    },
  },
});

/** Both handle resolvers in frontend/.env.example (VITE_ATPROTO_HANDLE_RESOLVER_URLS). */
const HANDLE_RESOLVER_URLS = [
  "https://public.api.bsky.app",
  "https://bsky.social",
];
/** VITE_ATPROTO_PLC_DIRECTORY_URL in frontend/.env.example. */
const PLC_DIRECTORY_URL = "https://plc.directory";
/** The fake account's PDS (personal data server), named in its DID document. */
const PDS_URL = "https://pds.password.test";

/** Every URL the fake servers answer. */
const FAKE_SERVER_PATTERN =
  /^https:\/\/(public\.api\.bsky\.app|bsky\.social|plc\.directory|pds\.password\.test)\//;

/** HTTP statuses the fake servers answer with. */
const HTTP_STATUS = Object.freeze({
  ok: 200,
  noContent: 204,
  badRequest: 400,
  unauthorized: 401,
  notImplemented: 501,
});

const CORS_HEADERS = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
});

const DID_DOCUMENT = Object.freeze({
  "@context": ["https://www.w3.org/ns/did/v1"],
  id: PASSWORD_ACCOUNT.did,
  alsoKnownAs: [`at://${PASSWORD_ACCOUNT.handle}`],
  service: [
    {
      id: "#atproto_pds",
      type: "AtprotoPersonalDataServer",
      serviceEndpoint: PDS_URL,
    },
  ],
});

/** The bearer-token prefix of an Authorization header. */
const BEARER_PREFIX = /^Bearer /;

/**
 * Answer a request with JSON (plus the CORS headers).
 * @param {import('@playwright/test').Route} route - the intercepted request
 * @param {object} body - the JSON body to answer with
 * @param {number} [status] - the HTTP status (default 200)
 * @returns {Promise<void>} - resolves once the answer is sent
 */
const fulfillJson = (route, body, status = HTTP_STATUS.ok) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  });

/**
 * The account's session, as createSession and refreshSession answer it.
 * @param {number} generation - how many sessions the fake PDS has handed out
 * @returns {object} - the account's DID, handle and that session's tokens
 */
const sessionBody = (generation) => ({
  did: PASSWORD_ACCOUNT.did,
  handle: PASSWORD_ACCOUNT.handle,
  accessJwt: `e2e-access-${generation}`,
  refreshJwt: `e2e-refresh-${generation}`,
});

/** What a real PDS answers createSession with for a wrong handle or password. */
const WRONG_PASSWORD_BODY = Object.freeze({
  error: "AuthenticationRequired",
  message: "Invalid identifier or password",
});

/**
 * The token in a request's Authorization header.
 * @param {import('@playwright/test').Request} request - the intercepted request
 * @returns {string} - the bearer token, or "" when there is none
 */
const bearerOf = (request) =>
  (request.headers().authorization ?? "").replace(BEARER_PREFIX, "");

/**
 * Answer a handle resolver: only the test account's handle resolves.
 * @param {import('@playwright/test').Route} route - the resolveHandle request
 * @returns {Promise<void>} - resolves once the answer is sent
 */
function answerResolveHandle(route) {
  const handle = new URL(route.request().url()).searchParams.get("handle");
  if (handle === PASSWORD_ACCOUNT.handle)
    return fulfillJson(route, { did: PASSWORD_ACCOUNT.did });
  return fulfillJson(
    route,
    { error: "InvalidRequest", message: "Unable to resolve handle" },
    HTTP_STATUS.badRequest,
  );
}

/** The fake PDS's profile reads: the profile record and its avatar file. */
const PROFILE_HANDLERS = Object.freeze({
  "com.atproto.repo.getRecord": (_request, route) =>
    fulfillJson(route, PROFILE_RECORD),
  "com.atproto.sync.getBlob": (_request, route) =>
    route.fulfill({
      status: HTTP_STATUS.ok,
      contentType: "image/png",
      headers: CORS_HEADERS,
      body: AVATAR_PNG,
    }),
});

/**
 * The fake PDS's XRPC methods, each answering one call.
 * @param {{createSessionCalls: number, deletedSessions: number}} seen - what the fake
 *   PDS saw, counted as the story runs
 * @returns {Record<string, function(import('@playwright/test').Request,
 *   import('@playwright/test').Route): Promise<void>>} - the handlers, by XRPC method
 */
function pdsHandlers(seen) {
  let generation = 0;
  return {
    "com.atproto.server.createSession": (request, route) => {
      seen.createSessionCalls += 1;
      const { identifier, password } = JSON.parse(request.postData() ?? "{}");
      const known = [PASSWORD_ACCOUNT.handle, PASSWORD_ACCOUNT.did].includes(
        identifier,
      );
      if (!known || password !== PASSWORD_ACCOUNT.appPassword)
        return fulfillJson(
          route,
          WRONG_PASSWORD_BODY,
          HTTP_STATUS.unauthorized,
        );
      generation += 1;
      return fulfillJson(route, sessionBody(generation));
    },
    "com.atproto.server.refreshSession": (request, route) => {
      if (bearerOf(request) !== sessionBody(generation).refreshJwt)
        return fulfillJson(
          route,
          { error: "ExpiredToken", message: "Token has expired" },
          HTTP_STATUS.badRequest,
        );
      generation += 1;
      return fulfillJson(route, sessionBody(generation));
    },
    "com.atproto.server.deleteSession": (_request, route) => {
      seen.deletedSessions += 1;
      return route.fulfill({
        status: HTTP_STATUS.ok,
        headers: CORS_HEADERS,
        body: "",
      });
    },
    "com.atproto.server.getSession": (_request, route) =>
      fulfillJson(route, sessionBody(generation)),
    "com.atproto.repo.describeRepo": (_request, route) =>
      fulfillJson(route, {
        did: PASSWORD_ACCOUNT.did,
        handle: PASSWORD_ACCOUNT.handle,
      }),
    "com.atproto.repo.listRecords": (_request, route) =>
      fulfillJson(route, { records: [] }),
    ...PROFILE_HANDLERS,
  };
}

/**
 * Answer one XRPC call to the fake PDS. Service auth (live notifications) is covered
 * by the OAuth stories; here the fake PDS declines it, like any method it does not
 * fake, and the app carries on without the notification stream.
 * @param {ReturnType<typeof pdsHandlers>} handlers - the faked methods
 * @param {import('@playwright/test').Route} route - the intercepted request
 * @returns {Promise<void>} - resolves once the answer is sent
 */
function answerPdsCall(handlers, route) {
  const request = route.request();
  const method = new URL(request.url()).pathname.replace("/xrpc/", "");
  const handler = handlers[method];
  if (handler) return handler(request, route);
  return fulfillJson(
    route,
    { error: "MethodNotImplemented", message: `${method} is not faked here` },
    HTTP_STATUS.notImplemented,
  );
}

/**
 * Install the fake servers on a browser context.
 * @param {import('@playwright/test').BrowserContext} context - the story's context
 * @param {{pdsDown?: boolean}} [options] - pdsDown: the PDS cannot be reached at all
 * @returns {Promise<{createSessionCalls: number, deletedSessions: number}>} - what the
 *   fake PDS saw, updated as the story runs
 */
export async function installMockPasswordPds(
  context,
  { pdsDown = false } = {},
) {
  const seen = { createSessionCalls: 0, deletedSessions: 0 };
  const handlers = pdsHandlers(seen);
  for (const resolver of HANDLE_RESOLVER_URLS)
    await context.route(
      `${resolver}/xrpc/com.atproto.identity.resolveHandle*`,
      answerResolveHandle,
    );
  await context.route(`${PLC_DIRECTORY_URL}/${PASSWORD_ACCOUNT.did}`, (route) =>
    fulfillJson(route, DID_DOCUMENT),
  );
  await context.route(`${PDS_URL}/xrpc/**`, (route) =>
    pdsDown ? route.abort("connectionrefused") : answerPdsCall(handlers, route),
  );
  // Playwright tries the most recently added route first, so this must come last to
  // answer CORS preflights before the handlers above.
  await context.route(FAKE_SERVER_PATTERN, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: HTTP_STATUS.noContent, headers: CORS_HEADERS })
      : route.fallback(),
  );
  return seen;
}
