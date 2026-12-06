/**
 * The logged-in account's profile picture (avatar), for the page header (#3).
 *
 * A Bluesky avatar is a blob (an uploaded file) named in the account's profile record
 * (app.bsky.actor.profile, record key "self"). Both live on the account's own PDS and
 * are public, so the picture is read from there with no login: find the PDS (the same
 * handle → DID → PDS lookups as the app-password login, accountServerDiscovery.js),
 * read the profile record, and point an <img> at the PDS's getBlob URL. This works the
 * same for every login method.
 * Any failure (no profile, no avatar, an unreachable PDS) means "no avatar": the header
 * then shows the handle's first letter instead.
 * @module login/accountAvatar
 */
import { runInBackground } from "../util.js";
import { getXrpcJson } from "../xrpc/xrpcRequests.js";
import { findAccountPds } from "./accountServerDiscovery.js";

/** Collection and record key of a Bluesky profile record. */
const PROFILE_COLLECTION = "app.bsky.actor.profile";
const PROFILE_RECORD_KEY = "self";

/** The XRPC calls that read the profile record and serve its avatar file. */
const GET_RECORD_PATH = "/xrpc/com.atproto.repo.getRecord";
const GET_BLOB_PATH = "/xrpc/com.atproto.sync.getBlob";

/**
 * The content id (CID) of the avatar blob in a profile record.
 * @param {object} profile - the decoded getRecord reply (untrusted)
 * @returns {string|null} - the blob's CID, or null when the profile has no avatar
 */
export function avatarCidFromProfile(profile) {
  const cid = profile?.value?.avatar?.ref?.$link;
  return typeof cid === "string" && cid ? cid : null;
}

/**
 * Find the avatar of an account.
 * @param {import('./accountServerDiscovery.js').DiscoveryServices} services - the
 *   fetch and the identity services to ask
 * @param {string} accountDid - the account's DID
 * @returns {Promise<string|null>} - the avatar's URL, or null when there is none or it
 *   could not be looked up
 */
export async function findAvatarUrl(services, accountDid) {
  try {
    const pdsUrl = await findAccountPds(services, accountDid);
    const did = encodeURIComponent(accountDid);
    const profile = await getXrpcJson(
      services.fetchImpl,
      `${pdsUrl}${GET_RECORD_PATH}?repo=${did}&collection=${PROFILE_COLLECTION}&rkey=${PROFILE_RECORD_KEY}`,
    );
    const cid = avatarCidFromProfile(profile);
    return cid
      ? `${pdsUrl}${GET_BLOB_PATH}?did=${did}&cid=${encodeURIComponent(cid)}`
      : null;
  } catch {
    return null; // no profile record, or a lookup failed: show no avatar
  }
}

/**
 * Create a cache of avatar URLs, looked up once per account.
 * @param {{services: import('./accountServerDiscovery.js').DiscoveryServices,
 *   onFound: () => void}} options - where to look avatars up, and what to call when a
 *   lookup found one (e.g. redraw the header)
 * @returns {{avatarFor(did: string|null|undefined): (string|null)}} - the account's
 *   avatar URL when already known; otherwise null, and the lookup starts
 * @throws {TypeError} when onFound is not a function
 */
export function createAvatarCache({ services, onFound }) {
  if (typeof onFound !== "function")
    throw new TypeError("createAvatarCache needs an onFound function");
  const found = new Map();
  const started = new Set();
  return {
    avatarFor(did) {
      if (!did) return null;
      if (found.has(did)) return found.get(did);
      if (!started.has(did)) {
        started.add(did);
        runInBackground(
          findAvatarUrl(services, did).then((url) => {
            found.set(did, url);
            if (url) onFound();
          }),
          "Loading the avatar",
        );
      }
      return null;
    },
  };
}
