/**
 * "Copy link" for an event: puts its shareable URL on the clipboard.
 * @module eventLinks
 */
import { shareUrl } from "./router.js";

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
