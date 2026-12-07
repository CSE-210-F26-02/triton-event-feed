/**
 * How the page shows which buttons need a connection (#30). A button that writes over
 * the network carries REQUIRES_CONNECTION_DATASET; while the browser is offline the page
 * root carries data-connection="offline", and one rule in styles.css dims those buttons.
 *
 * The buttons stay clickable on purpose: pressing one explains why it cannot work now
 * (connectionGuard.js), which a truly disabled button could not do.
 * @module views/connectionRequired
 */

/**
 * The data-* attribute (as a dataset entry) marking a button that needs a connection:
 * data-requires-connection="true". Matched by styles.css.
 */
export const REQUIRES_CONNECTION_DATASET = Object.freeze({
  requiresConnection: "true",
});

/** Values of the page root's data-connection attribute. Matched by styles.css. */
export const PAGE_CONNECTION_STATES = Object.freeze({
  online: "online",
  offline: "offline",
});

/**
 * Mark the page as online or offline, so the buttons that need a connection are dimmed
 * while offline.
 * @param {HTMLElement|null|undefined} pageRoot - the <html> element
 * @param {boolean} online - whether the browser has a connection
 * @returns {void}
 */
export function markPageConnection(pageRoot, online) {
  if (!pageRoot?.dataset) return;
  pageRoot.dataset.connection = online
    ? PAGE_CONNECTION_STATES.online
    : PAGE_CONNECTION_STATES.offline;
}
