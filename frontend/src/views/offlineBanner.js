/**
 * The offline banner (#30): while the browser is offline, a note at the top of the page
 * says that the events shown are saved copies and that posting and subscribing need a
 * connection. It is a status region, so screen readers announce it when it appears.
 * @module views/offlineBanner
 */
import { createElementTree } from "../dom.js";

/** The banner's first sentence: what the user is looking at. */
export const OFFLINE_BANNER_MESSAGE = "You're offline — showing saved events.";

/** The banner's second sentence: what cannot work until the connection is back. */
export const OFFLINE_WRITE_ACTIONS_NOTE =
  "Posting and subscribing need a connection.";

/**
 * Create the banner in its page element (index.html's #offline-banner).
 * @param {HTMLElement} bannerElement - where the banner is shown
 * @returns {{render(online: boolean): void}} - shows the banner while offline and
 *   hides it while online
 * @throws {TypeError} when there is no element to show the banner in
 */
export function createOfflineBanner(bannerElement) {
  if (!bannerElement?.replaceChildren)
    throw new TypeError("createOfflineBanner needs the banner element");
  bannerElement.replaceChildren(
    createElementTree(
      "strong",
      { class: "offline-banner__message" },
      OFFLINE_BANNER_MESSAGE,
    ),
    ` ${OFFLINE_WRITE_ACTIONS_NOTE}`,
  );
  return {
    render(online) {
      bannerElement.hidden = Boolean(online);
    },
  };
}
