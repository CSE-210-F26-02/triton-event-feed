/**
 * Links about an event that lead off its card: "Copy link" (its shareable URL on the
 * clipboard) and its host's Bluesky profile. Map links are in events/directions.js.
 * @module events/eventLinks
 */
import { shareUrl } from "../router.js";

/** Bluesky's public profile page; the handle or DID follows. */
const BLUESKY_PROFILE_URL = "https://bsky.app/profile/";
/** A handle: dot-separated letters, digits and hyphens, e.g. "alice.bsky.social". */
const HANDLE_PATTERN = /^[a-z0-9.-]+\.[a-z0-9-]+$/i;
/** Every permanent account id (DID) starts with this. */
const DID_PREFIX = "did:";

export const LINK_COPIED_MESSAGE = "Link copied.";
export const LINK_COPY_FAILED_MESSAGE =
  "Could not copy — use the address bar link instead.";

/**
 * Copy an event's shareable URL to the clipboard and say whether it worked.
 * @param {string} uri - the event's AT URI
 * @param {{toast: (message: string, options?: object) => void,
 *   clipboard?: {writeText(text: string): Promise<void>}}} dependencies - shows the
 *   outcome; the clipboard is injected for tests
 * @returns {Promise<boolean>} - true when the link was copied
 */
export async function copyEventLink(
  uri,
  { toast, clipboard = globalThis.navigator?.clipboard },
) {
  try {
    await clipboard.writeText(shareUrl(uri));
    toast(LINK_COPIED_MESSAGE);
    return true;
  } catch {
    toast(LINK_COPY_FAILED_MESSAGE, { kind: "error" });
    return false;
  }
}

/**
 * Tell whether a value looks like a Bluesky handle.
 * @param {unknown} value - the untrusted value to check
 * @returns {boolean} - true for a string shaped like "alice.bsky.social"
 */
const looksLikeHandle = (value) =>
  typeof value === "string" && HANDLE_PATTERN.test(value);

/**
 * Bluesky profile URL for a username (handle, preferred) or permanent account id (DID).
 * @param {unknown} [handle] - e.g. "alice.bsky.social" (untrusted)
 * @param {unknown} [authorDid] - e.g. "did:plc:abc" (untrusted)
 * @returns {string|null} - the profile URL, or null when neither is usable
 */
export function blueskyProfileUrl(handle, authorDid) {
  const isDid =
    typeof authorDid === "string" && authorDid.startsWith(DID_PREFIX);
  const actor = looksLikeHandle(handle) ? handle : isDid ? authorDid : null;
  return actor
    ? `${BLUESKY_PROFILE_URL}${encodeURIComponent(actor).replaceAll(/%3A/gi, ":")}`
    : null;
}
