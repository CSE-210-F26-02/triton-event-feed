/**
 * Record addresses (AT URIs): the one place their syntax is written down.
 *
 * Every record an AT Protocol account stores has an address of the form
 * at://<owner's account DID>/<record type NSID>/<record key>, e.g.
 * "at://did:plc:ab12cd/app.communitymap.event/3kxyz". The backend's twin is
 * backend/atproto_ids.py (build_at_uri, parse_at_uri). Terms:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module atUri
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
