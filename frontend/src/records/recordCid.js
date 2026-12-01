/**
 * A record's fingerprint (CID), computed the way a PDS (account server) computes it.
 *
 * This needs the DAG-CBOR encoder and CID libraries (@atproto/lex-cbor and lex-data,
 * about 13 KB compressed), so the dev writer loads this module the first time it saves
 * a record instead of at startup. Kept out of devWriter.js on purpose: app.js imports
 * the dev writer at startup, so merging the two would put these libraries into the
 * page's first download.
 * @module records/recordCid
 */
import { encode as encodeDagCbor } from "@atproto/lex-cbor";
import { cidForCbor } from "@atproto/lex-data";

/**
 * The fingerprint (CID) a PDS gives a record: the hash of its DAG-CBOR encoding. Same
 * result as cidForLex from @atproto/lex-cbor; the bytes are copied into a Uint8Array
 * made here first, because the hasher checks `instanceof Uint8Array` and rejects the
 * encoder's array when it comes from another JavaScript realm (as in the jsdom tests).
 * @param {object} record - the record's JSON (no floating-point numbers, like every
 *   AT Protocol record; coordinates are strings)
 * @returns {Promise<string>} - the CID, e.g. "bafyrei..."
 */
export async function recordCid(record) {
  const encodedRecord = Uint8Array.from(encodeDagCbor(record));
  return (await cidForCbor(encodedRecord)).toString();
}
