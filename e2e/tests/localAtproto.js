/**
 * Story helpers for the local AT Protocol network (#1, localPds/): read its seed, and
 * send the app's identity lookups to it.
 *
 * The app is built with the public services in frontend/.env.example (plc.directory,
 * public.api.bsky.app, bsky.social). In a story using the local network, requests to
 * them are answered by the local PLC directory and PDS instead, like a hosts-file entry:
 * the app's real lookups run, against real AT Protocol servers, and nothing reaches the
 * public network. The same goes for the PDS's public address (LOCAL_PDS_PUBLIC_URL),
 * which its accounts' DID documents name.
 */
import { test } from "@playwright/test";
import {
  LOCAL_PDS_ENABLED,
  LOCAL_PDS_PUBLIC_URL,
  LOCAL_PDS_SKIP_REASON,
  LOCAL_PDS_URL,
  LOCAL_PLC_URL,
  LOCAL_SEED_URL,
} from "../localPds/localPdsConfig.js";

export { LOCAL_PDS_ENABLED, LOCAL_PDS_PUBLIC_URL };

/** The public services the app is built with, and the local server answering each. */
const LOCAL_STAND_INS = Object.freeze([
  { publicOrigin: "https://plc.directory", localOrigin: LOCAL_PLC_URL },
  { publicOrigin: "https://public.api.bsky.app", localOrigin: LOCAL_PDS_URL },
  { publicOrigin: "https://bsky.social", localOrigin: LOCAL_PDS_URL },
  { publicOrigin: LOCAL_PDS_PUBLIC_URL, localOrigin: LOCAL_PDS_URL },
]);

/**
 * Skip the current story when the local network does not run here (Windows).
 * @returns {void}
 */
export function requireLocalPds() {
  test.skip(!LOCAL_PDS_ENABLED, LOCAL_PDS_SKIP_REASON);
}

/**
 * The seed: the test accounts and sample events on the local PDS.
 * @returns {Promise<{student: {handle: string, did: string, appPassword: string,
 *   avatarCid: string}, host: {handle: string, did: string},
 *   events: Array<{did: string, rkey: string, uri: string, cid: string,
 *   record: object}>}>} - see localPds/seededNetwork.js
 */
export async function readSeed() {
  const response = await fetch(LOCAL_SEED_URL);
  if (!response.ok) throw new Error(`no local PDS seed: ${response.status}`);
  return response.json();
}

/**
 * Answer the app's requests to the public identity services from the local network.
 * @param {import('@playwright/test').BrowserContext} context - the story's context
 * @returns {Promise<void>} - resolves once the routes are installed
 */
export async function useLocalNetwork(context) {
  for (const { publicOrigin, localOrigin } of LOCAL_STAND_INS)
    await context.route(`${publicOrigin}/**`, async (route) => {
      const request = route.request();
      const response = await route.fetch({
        url: request.url().replace(publicOrigin, localOrigin),
      });
      await route.fulfill({ response });
    });
}
