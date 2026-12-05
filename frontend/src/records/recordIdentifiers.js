/**
 * Record identifiers: the one place a record's address (AT URI) and the key that names
 * a new record are written down.
 *
 * Every record an AT Protocol account stores has an address of the form
 * at://<owner's account DID>/<record type NSID>/<record key>, e.g.
 * "at://did:plc:ab12cd/app.communitymap.event/3kxyz". The record key is the record's
 * name within its type (like a file name); accounts name new records with a "TID"
 * (timestamp id), so later records sort after earlier ones. The backend's twin is
 * backend/atproto_ids.py (build_at_uri, parse_at_uri).
 *
 * This module imports nothing, so the router, the lexicon code and the ?mock stand-ins
 * (stubs/mockApi.js, stubs/mockPds.js) can name records without loading anything else.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/recordIdentifiers
 */

/** Every record address starts with this scheme. */
export const AT_URI_SCHEME = "at://";

/** at://<DID>/<collection>/<record key>, with nothing after the key. */
const RECORD_URI_PATTERN = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/;

/**
 * The three parts of a record's address.
 * @typedef {object} AtUriParts
 * @property {string} repoDid - the DID of the account whose repository holds the record
 * @property {string} collection - the record type (NSID), e.g. "app.communitymap.event"
 * @property {string} recordKey - the record's key within that collection (AT Protocol "rkey")
 */

/**
 * Build a record's address from its three parts.
 * @param {string} repoDid - the account that stores the record
 * @param {string} collection - the record type (NSID)
 * @param {string} recordKey - the record's key
 * @returns {string} - e.g. "at://did:plc:ab12cd/app.communitymap.event/3kxyz"
 */
export const buildAtUri = (repoDid, collection, recordKey) =>
  `${AT_URI_SCHEME}${repoDid}/${collection}/${recordKey}`;

/**
 * Split a record's address into its three parts.
 * @param {unknown} uri - the untrusted value to parse
 * @returns {AtUriParts|null} - the parts, or null when it is not a record's AT URI
 */
export function parseAtUri(uri) {
  if (typeof uri !== "string") return null;
  const match = RECORD_URI_PATTERN.exec(uri);
  return match
    ? { repoDid: match[1], collection: match[2], recordKey: match[3] }
    : null;
}

/** The 32 characters of a TID, in sort order. */
const BASE32_SORTABLE_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
/** A TID is always 13 characters long. */
const RECORD_KEY_LENGTH = 13;
/** Each character holds 5 bits (2^5 = 32 characters). */
const BITS_PER_CHARACTER = 5n;
const CHARACTER_MASK = (1n << BITS_PER_CHARACTER) - 1n;
/** The timestamp keeps its low 53 bits; a 10-bit clock id follows it. */
const TIMESTAMP_BITS = 53n;
const CLOCK_ID_BITS = 10n;
const CLOCK_ID_RANGE = 2 ** Number(CLOCK_ID_BITS);
const MICROSECONDS_PER_MILLISECOND = 1000n;

/** The last timestamp used, so keys made in the same microsecond still differ. */
let lastTimestampMicros = 0n;
/** A random id for this page, so two pages saving at once make different keys. */
const clockId = BigInt(Math.floor(Math.random() * CLOCK_ID_RANGE));

/**
 * Generate a record key (a record's name within its type, like a file name) in the
 * format real accounts use, a "TID" (timestamp id): 13 chars of base32-sortable encoding
 * of (microsecond timestamp << 10 | clock id), so later keys sort after earlier ones.
 * Monotonic within this page.
 * @param {number} [nowMs] - the time to encode, in milliseconds (default: now)
 * @returns {string} - the 13-character record key
 */
export function generateTimestampRecordKey(nowMs = Date.now()) {
  let timestampMicros =
    BigInt(Math.floor(nowMs)) * MICROSECONDS_PER_MILLISECOND;
  if (timestampMicros <= lastTimestampMicros)
    timestampMicros = lastTimestampMicros + 1n;
  lastTimestampMicros = timestampMicros;
  const timestampMask = (1n << TIMESTAMP_BITS) - 1n;
  let remainingBits =
    ((timestampMicros & timestampMask) << CLOCK_ID_BITS) | clockId;
  let encodedRecordKey = "";
  // A counted loop on purpose: a record key is always RECORD_KEY_LENGTH characters,
  // one per 5-bit group, so there is no collection to iterate.
  for (
    let characterIndex = 0;
    characterIndex < RECORD_KEY_LENGTH;
    characterIndex++
  ) {
    encodedRecordKey =
      BASE32_SORTABLE_ALPHABET[Number(remainingBits & CHARACTER_MASK)] +
      encodedRecordKey;
    remainingBits >>= BITS_PER_CHARACTER;
  }
  return encodedRecordKey;
}
