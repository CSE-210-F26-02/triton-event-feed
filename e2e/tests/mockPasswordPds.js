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
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 */

/** The seeded test account. Its app password is test-only and unlocks nothing real. */
export const PASSWORD_ACCOUNT = Object.freeze({
  handle: 'password-e2e.test',
  // A did:plc id is exactly 24 characters of base32 (a-z, 2-7).
  did: 'did:plc:passwordtestaccounte2eab',
  appPassword: 'e2e1-test-pass-word',
});

/** Both handle resolvers in frontend/.env.example (VITE_ATPROTO_HANDLE_RESOLVER_URLS). */
const HANDLE_RESOLVER_URLS = ['https://public.api.bsky.app', 'https://bsky.social'];
/** VITE_ATPROTO_PLC_DIRECTORY_URL in frontend/.env.example. */
const PLC_DIRECTORY_URL = 'https://plc.directory';
const PDS_URL = 'https://pds.password.test';

/** Every URL the fake servers answer. */
const FAKE_SERVER_PATTERN = /^https:\/\/(public\.api\.bsky\.app|bsky\.social|plc\.directory|pds\.password\.test)\//;

const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
});

const DID_DOCUMENT = Object.freeze({
  '@context': ['https://www.w3.org/ns/did/v1'],
  id: PASSWORD_ACCOUNT.did,
  alsoKnownAs: [`at://${PASSWORD_ACCOUNT.handle}`],
  service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS_URL }],
});

/**
 * Answer a request with JSON (plus the CORS headers).
 * @param {import('@playwright/test').Route} route
 * @param {object} body
 * @param {number} [status]
 */
const fulfillJson = (route, body, status = 200) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  });

/**
 * Install the fake servers on a browser context.
 * @param {import('@playwright/test').BrowserContext} context
 * @param {{pdsDown?: boolean}} [options] pdsDown: the PDS cannot be reached at all
 * @returns {Promise<{createSessionCalls: number, deletedSessions: number}>} what the
 *   fake PDS saw, updated as the story runs
 */
export async function installMockPasswordPds(context, { pdsDown = false } = {}) {
  const seen = { createSessionCalls: 0, deletedSessions: 0 };
  let tokenGeneration = 0;
  const tokens = () => ({
    accessJwt: `e2e-access-${tokenGeneration}`,
    refreshJwt: `e2e-refresh-${tokenGeneration}`,
  });

  for (const resolver of HANDLE_RESOLVER_URLS)
    await context.route(`${resolver}/xrpc/com.atproto.identity.resolveHandle*`, (route) => {
      const handle = new URL(route.request().url()).searchParams.get('handle');
      return handle === PASSWORD_ACCOUNT.handle
        ? fulfillJson(route, { did: PASSWORD_ACCOUNT.did })
        : fulfillJson(route, { error: 'InvalidRequest', message: 'Unable to resolve handle' }, 400);
    });
  await context.route(`${PLC_DIRECTORY_URL}/${PASSWORD_ACCOUNT.did}`, (route) => fulfillJson(route, DID_DOCUMENT));
  await context.route(`${PDS_URL}/xrpc/**`, (route) => (pdsDown ? route.abort('connectionrefused') : answerPdsCall(route)));
  // Playwright tries the most recently added route first, so this must come last to
  // answer CORS preflights before the handlers above.
  await context.route(FAKE_SERVER_PATTERN, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: CORS_HEADERS })
      : route.fallback(),
  );

  /**
   * Answer one XRPC call to the fake PDS.
   * @param {import('@playwright/test').Route} route
   */
  function answerPdsCall(route) {
    const request = route.request();
    const method = new URL(request.url()).pathname.replace('/xrpc/', '');
    const bearer = (request.headers().authorization ?? '').replace(/^Bearer /, '');
    if (method === 'com.atproto.server.createSession') {
      seen.createSessionCalls += 1;
      const { identifier, password } = JSON.parse(request.postData() ?? '{}');
      const known = identifier === PASSWORD_ACCOUNT.handle || identifier === PASSWORD_ACCOUNT.did;
      if (!known || password !== PASSWORD_ACCOUNT.appPassword)
        return fulfillJson(route, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' }, 401);
      tokenGeneration += 1;
      return fulfillJson(route, { did: PASSWORD_ACCOUNT.did, handle: PASSWORD_ACCOUNT.handle, ...tokens() });
    }
    if (method === 'com.atproto.server.refreshSession') {
      if (bearer !== tokens().refreshJwt)
        return fulfillJson(route, { error: 'ExpiredToken', message: 'Token has expired' }, 400);
      tokenGeneration += 1;
      return fulfillJson(route, { did: PASSWORD_ACCOUNT.did, handle: PASSWORD_ACCOUNT.handle, ...tokens() });
    }
    if (method === 'com.atproto.server.deleteSession') {
      seen.deletedSessions += 1;
      return route.fulfill({ status: 200, headers: CORS_HEADERS, body: '' });
    }
    if (method === 'com.atproto.repo.describeRepo')
      return fulfillJson(route, { did: PASSWORD_ACCOUNT.did, handle: PASSWORD_ACCOUNT.handle });
    if (method === 'com.atproto.repo.listRecords') return fulfillJson(route, { records: [] });
    // Service auth (live notifications) is covered by the OAuth stories; here the fake
    // PDS declines it, and the app carries on without the notification stream.
    return fulfillJson(route, { error: 'MethodNotImplemented', message: `${method} is not faked here` }, 501);
  }

  return seen;
}
