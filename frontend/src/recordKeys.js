/**
 * Record keys in the format real AT Protocol accounts use.
 *
 * A record key is a record's name within its type (like a file name). Accounts name new
 * records with a "TID" (timestamp id), so later records sort after earlier ones. Kept
 * apart from the dev writer, which also needs the record-fingerprint libraries, so the
 * ?mock fake account server (stubs/mockPds.js) can name records without them.
 * @module recordKeys
 */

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
