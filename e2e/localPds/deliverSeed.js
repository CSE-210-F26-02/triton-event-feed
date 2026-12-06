/**
 * Playwright global setup (#1): once the backend and the local AT Protocol network are
 * up, hand the backend what the real network would tell it about the seed.
 *
 * In production the backend learns about new events from Jetstream (the live network
 * feed), which a local PDS does not have. So each event seeded on the local PDS is sent
 * to the backend's dev-only /api/dev/records route as the same commit Jetstream would
 * deliver, with the record's real URI and CID, and the seeded accounts' DID documents
 * (from the local PLC directory) are registered with /api/dev/did-documents, so the
 * backend can check their service auth tokens (live notifications).
 * Without the local network (Windows, see localPdsConfig.js) there is nothing to do.
 * @module localPds/deliverSeed
 */
import { APP_ORIGIN } from "../appOrigin.js";
import {
  LOCAL_PDS_ENABLED,
  LOCAL_PLC_URL,
  LOCAL_SEED_URL,
} from "./localPdsConfig.js";

/** Jetstream times its messages in microseconds since 1970. */
const MICROSECONDS_PER_MILLISECOND = 1000;

/**
 * Send JSON to a backend dev route.
 * @param {string} path - e.g. "/api/dev/records"
 * @param {object} body - the JSON body
 * @returns {Promise<void>} - resolves once the backend accepted it
 * @throws {Error} when the backend refused it
 */
async function postToBackend(path, body) {
  const response = await fetch(`${APP_ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`${path} refused the seed: ${response.status}`);
}

/**
 * Read JSON from the local network.
 * @param {string} url - the address
 * @returns {Promise<object>} - the decoded reply
 * @throws {Error} when the request failed
 */
async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

/**
 * Deliver the seed to the backend.
 * @returns {Promise<void>} - resolves once every event and DID document was delivered
 */
export default async function deliverSeed() {
  if (!LOCAL_PDS_ENABLED) return;
  const seed = await getJson(LOCAL_SEED_URL);
  for (const { did } of [seed.student, seed.host])
    await postToBackend(
      "/api/dev/did-documents",
      await getJson(`${LOCAL_PLC_URL}/${did}`),
    );
  for (const { did, rkey, cid, record } of seed.events)
    await postToBackend("/api/dev/records", {
      did,
      time_us: Date.now() * MICROSECONDS_PER_MILLISECOND,
      kind: "commit",
      commit: {
        operation: "create",
        collection: record.$type,
        rkey,
        cid,
        record,
      },
    });
}
