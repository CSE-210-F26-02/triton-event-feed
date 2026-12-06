/**
 * The local AT Protocol network's seed data (#1): test accounts on the local PDS, and
 * sample events written to one of them, through the same XRPC calls a real client uses.
 *
 * Passwords are generated per run, so no password is written in the repo; the app
 * password the login stories type comes from the seed endpoint (network.js).
 * @module localPds/seededNetwork
 */
import { randomBytes } from "node:crypto";

/** The record type (NSID) of our events (lexicons/app/communitymap/event.json). */
export const EVENT_COLLECTION = "app.communitymap.event";

/** Handles of the seeded accounts. The local PDS hosts handles ending in ".test". */
export const STUDENT_HANDLE = "student.test";
export const HOST_HANDLE = "local-host-club.test";

/** Names of the sample events seeded on the host account (unique in the feed). */
export const SEEDED_EVENT_NAMES = Object.freeze([
  "Local PDS Welcome Mixer",
  "Local PDS Study Night",
]);

/** Tag of every seeded event, so the stories can find them all. */
export const SEEDED_EVENT_TAG = "local-pds";

/** A 1×1 PNG: the student's profile picture (avatar). */
const AVATAR_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** One hour, in milliseconds. */
const ONE_HOUR_MS = 60 * 60 * 1000;

/** Where the seeded events take place (UC San Diego, Price Center). */
const EVENT_LOCATION = Object.freeze({
  name: "Price Center",
  lat: 32.8797,
  lng: -117.2362,
});

/**
 * A fresh random password, used once per run.
 * @returns {string} - 24 random hex characters
 */
const randomPassword = () => randomBytes(12).toString("hex");

/**
 * Create an XRPC client for the PDS.
 * @param {string} pdsUrl - the PDS's address
 * @returns {{post(method: string, body: (object|Buffer), options?: {token?: string,
 *   contentType?: string}): Promise<object>}} - sends a procedure call and returns its
 *   decoded reply
 */
function xrpcClient(pdsUrl) {
  return {
    async post(method, body, { token, contentType = "application/json" } = {}) {
      const response = await fetch(`${pdsUrl}/xrpc/${method}`, {
        method: "POST",
        headers: {
          "content-type": contentType,
          ...(token && { authorization: `Bearer ${token}` }),
        },
        body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
      });
      const reply = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          `${method} failed: ${response.status} ${JSON.stringify(reply)}`,
        );
      return reply;
    },
  };
}

/**
 * Create an account and return its session.
 * @param {ReturnType<typeof xrpcClient>} xrpc - the PDS client
 * @param {string} handle - the account's handle
 * @returns {Promise<{did: string, handle: string, accessJwt: string}>} - the session
 */
const createAccount = (xrpc, handle) =>
  xrpc.post("com.atproto.server.createAccount", {
    handle,
    email: `${handle}@example.test`,
    password: randomPassword(),
  });

/**
 * Give the student an app password and a profile with an avatar.
 * @param {ReturnType<typeof xrpcClient>} xrpc - the PDS client
 * @param {{did: string, handle: string, accessJwt: string}} session - the student's
 *   session
 * @returns {Promise<{handle: string, did: string, appPassword: string,
 *   avatarCid: string}>} - what the login stories need
 */
async function seedStudent(xrpc, session) {
  const token = session.accessJwt;
  const { password: appPassword } = await xrpc.post(
    "com.atproto.server.createAppPassword",
    { name: "e2e stories" },
    { token },
  );
  const { blob } = await xrpc.post("com.atproto.repo.uploadBlob", AVATAR_PNG, {
    token,
    contentType: "image/png",
  });
  await xrpc.post(
    "com.atproto.repo.putRecord",
    {
      repo: session.did,
      collection: "app.bsky.actor.profile",
      rkey: "self",
      record: {
        $type: "app.bsky.actor.profile",
        displayName: "E2E Student",
        avatar: blob,
      },
    },
    { token },
  );
  return {
    handle: session.handle,
    did: session.did,
    appPassword,
    avatarCid: blob.ref.$link,
  };
}

/**
 * One sample event record.
 * @param {string} name - the event's name
 * @param {number} startsInHours - how far from now it starts
 * @returns {object} - an app.communitymap.event record
 */
function eventRecord(name, startsInHours) {
  const startsAt = Date.now() + startsInHours * ONE_HOUR_MS;
  return {
    $type: EVENT_COLLECTION,
    name,
    description: "Seeded on the local PDS for the e2e stories (#1).",
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(startsAt + 2 * ONE_HOUR_MS).toISOString(),
    location: EVENT_LOCATION,
    tags: [SEEDED_EVENT_TAG],
    createdAt: new Date().toISOString(),
  };
}

/**
 * Write the sample events to the host's account.
 * @param {ReturnType<typeof xrpcClient>} xrpc - the PDS client
 * @param {{did: string, accessJwt: string}} session - the host's session
 * @returns {Promise<Array<{did: string, rkey: string, uri: string, cid: string,
 *   record: object}>>} - each event as written: what Jetstream would deliver
 */
async function seedEvents(xrpc, session) {
  const events = [];
  for (const [index, name] of SEEDED_EVENT_NAMES.entries()) {
    const record = eventRecord(name, 24 * (index + 1));
    const { uri, cid } = await xrpc.post(
      "com.atproto.repo.createRecord",
      { repo: session.did, collection: EVENT_COLLECTION, record },
      { token: session.accessJwt },
    );
    events.push({
      did: session.did,
      rkey: uri.split("/").pop(),
      uri,
      cid,
      record,
    });
  }
  return events;
}

/**
 * Seed the local PDS: a student who logs in with an app password, and a club account
 * hosting the sample events.
 * @param {string} pdsUrl - the PDS's address
 * @returns {Promise<{student: Awaited<ReturnType<typeof seedStudent>>,
 *   host: {handle: string, did: string},
 *   events: Awaited<ReturnType<typeof seedEvents>>}>} - the seed, for the stories
 */
export async function seedNetwork(pdsUrl) {
  const xrpc = xrpcClient(pdsUrl);
  const student = await seedStudent(
    xrpc,
    await createAccount(xrpc, STUDENT_HANDLE),
  );
  const hostSession = await createAccount(xrpc, HOST_HANDLE);
  const events = await seedEvents(xrpc, hostSession);
  return {
    student,
    host: { handle: hostSession.handle, did: hostSession.did },
    events,
  };
}
