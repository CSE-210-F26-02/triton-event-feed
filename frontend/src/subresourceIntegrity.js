/**
 * Subresource Integrity (SRI): the expected hash of a file loaded from another site.
 *
 * The map library (Leaflet) comes from a CDN. Given its integrity value, the browser
 * refuses to run or apply the file unless its contents hash to exactly that value, so a
 * tampered or swapped copy on the CDN cannot run on our page. Format:
 * https://www.w3.org/TR/SRI/ ("sha384-" + the base64 digest; several may be listed,
 * separated by spaces). This module is plain JavaScript (no browser APIs), so the build
 * plugins in build/ use it too.
 * @module subresourceIntegrity
 */

/** One integrity hash: a SHA-2 algorithm, "-", then the base64 digest. */
const INTEGRITY_HASH_PATTERN = /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/;

/** The CORS mode a file with an integrity value must be fetched in. */
export const INTEGRITY_CROSS_ORIGIN_MODE = "anonymous";

/**
 * Check that a value is a well-formed integrity attribute value.
 * @param {unknown} value - e.g. "sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIH..."
 * @returns {boolean} - true when it lists one or more valid hashes
 */
export function isSubresourceIntegrity(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  return value
    .trim()
    .split(/\s+/)
    .every((hash) => INTEGRITY_HASH_PATTERN.test(hash));
}
