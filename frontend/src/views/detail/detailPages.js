/**
 * The detail pane's toolbar and its pages other than an event: "Loading event…",
 * "Event not found" and "Could not load this event".
 * @module views/detail/detailPages
 */
import { createElementTree } from "../../dom.js";

/** Id of the pane's title, which receives focus when the pane opens. */
export const DETAIL_TITLE_ID = "detail-title";

/** Text of the toolbar's Back button (it returns to the event list, #13). */
const BACK_LABEL = "Back";

/**
 * Toolbar with "Back" and (optionally) "Copy link".
 * @param {{onClose?: () => void, onCopyLink?: (uri: string) => void}} [handlers] - close
 *   the pane; copy the event's link
 * @param {string} [eventUri] - the event's AT URI (omitted on the not-found page)
 * @returns {HTMLElement} - the toolbar
 */
export function renderToolbar({ onClose, onCopyLink } = {}, eventUri) {
  return createElementTree(
    "div",
    { class: "detail__toolbar" },
    createElementTree(
      "button",
      { type: "button", class: "button", onclick: () => onClose?.() },
      createElementTree("span", { "aria-hidden": "true" }, "← "),
      BACK_LABEL,
    ),
    eventUri &&
      onCopyLink &&
      createElementTree(
        "button",
        {
          type: "button",
          class: "button",
          onclick: () => onCopyLink(eventUri),
        },
        "Copy link",
      ),
  );
}

/**
 * The pane's focusable title.
 * @param {string} text - the title text
 * @returns {HTMLElement} - the heading
 */
export const renderDetailTitle = (text) =>
  createElementTree(
    "h2",
    { id: DETAIL_TITLE_ID, class: "detail__title", tabindex: "-1" },
    text,
  );

/**
 * "Loading event…", shown while an event that is not in the feed is fetched. It carries
 * the title id, so focus lands on it while the pane loads.
 * @returns {HTMLElement} - the loading notice
 */
export const renderLoadingNotice = () =>
  createElementTree(
    "p",
    { id: DETAIL_TITLE_ID, class: "loading", role: "status", tabindex: "-1" },
    "Loading event…",
  );

/**
 * Friendly page for unknown / deleted / malformed event links.
 * @param {{onClose?: () => void}} [options] - closes the pane
 * @returns {HTMLElement} - the not-found page
 */
export const renderNotFound = (options = {}) =>
  createElementTree(
    "article",
    { class: "detail detail--missing", "aria-labelledby": DETAIL_TITLE_ID },
    renderToolbar(options),
    renderDetailTitle("Event not found"),
    createElementTree(
      "p",
      null,
      "This event may have been deleted, or the link may be mistyped.",
    ),
    createElementTree(
      "button",
      {
        type: "button",
        class: "button button--primary",
        onclick: () => options.onClose?.(),
      },
      "Browse all events",
    ),
  );

/**
 * Error page for failures other than "not found" (offline, server error).
 * @param {{onClose?: () => void, onRetry?: () => void}} [options] - closes the pane;
 *   retries the load
 * @returns {HTMLElement} - the error page
 */
export const renderLoadError = (options = {}) =>
  createElementTree(
    "article",
    { class: "detail detail--error", "aria-labelledby": DETAIL_TITLE_ID },
    renderToolbar(options),
    renderDetailTitle("Could not load this event"),
    createElementTree(
      "p",
      { role: "alert" },
      "Check your connection and try again.",
    ),
    createElementTree(
      "button",
      { type: "button", class: "button", onclick: () => options.onRetry?.() },
      "Try again",
    ),
  );
