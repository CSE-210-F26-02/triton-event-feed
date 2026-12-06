/**
 * Where the local AT Protocol network for the e2e stories (#1) listens, and whether it
 * runs on this machine.
 *
 * The network is @atproto/dev-env: a real PLC directory (the DID registry) and a real
 * PDS (account server), both in one Node process on fixed local ports, so the stories
 * log in, read profiles and write records without ever reaching a real Bluesky account.
 *
 * The PDS keeps each account in a folder named after its DID ("did:plc:…"), and
 * Windows does not allow ":" in folder names, so on Windows it is off unless
 * E2E_LOCAL_PDS=1 (e.g. inside WSL it is Linux, and on by default). E2E_LOCAL_PDS=0
 * turns it off anywhere. CI (Linux) always runs it.
 * @module localPds/localPdsConfig
 */

/** Ports of the PLC directory, the PDS, and the seed endpoint (see network.js). */
export const LOCAL_PLC_PORT = 2582;
export const LOCAL_PDS_PORT = 2583;
export const LOCAL_SEED_PORT = 2584;

/** Where the PLC directory and the PDS listen on this machine. */
export const LOCAL_PLC_URL = `http://localhost:${LOCAL_PLC_PORT}`;
export const LOCAL_PDS_URL = `http://localhost:${LOCAL_PDS_PORT}`;

/**
 * The PDS's public address: the one its accounts' DID documents name, so the one the
 * app sends logins, reads and avatar requests to. Like every real PDS it is https,
 * which the app's Content-Security-Policy allows; the stories forward it to
 * LOCAL_PDS_URL (tests/localAtproto.js). Nothing resolves this name outside the stories.
 */
export const LOCAL_PDS_PUBLIC_HOST = "pds.local.test";
export const LOCAL_PDS_PUBLIC_URL = `https://${LOCAL_PDS_PUBLIC_HOST}`;
/** Answers 200 with the seed (seededNetwork.js) once the network is seeded. */
export const LOCAL_SEED_URL = `http://localhost:${LOCAL_SEED_PORT}/seed`;

/**
 * Whether the local network runs, from E2E_LOCAL_PDS and the operating system.
 * @param {string|undefined} setting - the E2E_LOCAL_PDS environment variable
 * @param {string} platform - process.platform, e.g. "linux" or "win32"
 * @returns {boolean} - true when the stories get a local PLC directory and PDS
 */
export function localPdsEnabledFor(setting, platform) {
  if (setting === "1") return true;
  if (setting === "0") return false;
  return platform !== "win32";
}

/** Whether the local network runs in this test run. */
export const LOCAL_PDS_ENABLED = localPdsEnabledFor(
  process.env.E2E_LOCAL_PDS,
  process.platform,
);

/** Why the local-network stories are skipped when it does not run. */
export const LOCAL_PDS_SKIP_REASON =
  "the local PDS does not run on Windows (account folders are named after DIDs, which contain ':'); run the stories in WSL or CI, or set E2E_LOCAL_PDS=1 where it can run";
