/**
 * The account the app-password login stories (#3) log in as, and the servers behind it.
 *
 * Where the local AT Protocol network runs (CI, macOS, Linux, WSL), it is the seeded
 * student on the real local PDS (localPds/seededNetwork.js), so the stories check the
 * app against a real PDS: its handle resolution, DID document, createSession and app
 * passwords. On Windows, where that PDS cannot run, a route-intercepted fake answers
 * the same calls (mockPasswordPds.js).
 */
import {
  LOCAL_PDS_ENABLED,
  LOCAL_PDS_PUBLIC_URL,
  readSeed,
  useLocalNetwork,
} from "./localAtproto.js";
import { PASSWORD_ACCOUNT, installMockPasswordPds } from "./mockPasswordPds.js";

/**
 * Set up the account's servers for one story.
 * @param {import('@playwright/test').BrowserContext} context - the story's context
 * @param {{pdsDown?: boolean}} [options] - pdsDown: the account's PDS cannot be
 *   reached (its handle still resolves)
 * @returns {Promise<{handle: string, appPassword: string, avatarCid: string,
 *   onLocalPds: boolean}>} - who to log in as, the CID of their avatar, and whether
 *   the real local PDS answers
 */
export async function setUpPasswordAccount(context, { pdsDown = false } = {}) {
  if (!LOCAL_PDS_ENABLED) {
    await installMockPasswordPds(context, { pdsDown });
    return { ...PASSWORD_ACCOUNT, onLocalPds: false };
  }
  const { student } = await readSeed();
  await useLocalNetwork(context);
  // Only the account's PDS address fails: handle lookups go to the resolvers' own
  // addresses, so the handle still resolves. (The latest route added is tried first.)
  if (pdsDown)
    await context.route(`${LOCAL_PDS_PUBLIC_URL}/**`, (route) =>
      route.abort("connectionrefused"),
    );
  return { ...student, onLocalPds: true };
}

/**
 * Count the app's calls to one XRPC method, as the story runs.
 * @param {import('@playwright/test').Page} page - the story's page
 * @param {string} xrpcMethod - e.g. "com.atproto.server.createSession"
 * @returns {{readonly count: number}} - how many calls were sent so far
 */
export function countXrpcCalls(page, xrpcMethod) {
  let count = 0;
  page.on("request", (request) => {
    if (
      request.method() !== "OPTIONS" &&
      new URL(request.url()).pathname === `/xrpc/${xrpcMethod}`
    )
      count += 1;
  });
  return {
    get count() {
      return count;
    },
  };
}
