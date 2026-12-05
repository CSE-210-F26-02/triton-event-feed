/**
 * Focus keys: a stable name in data-focus-key on each focusable control of a list that
 * is redrawn as a whole (the event list), so keyboard focus can return to "the same"
 * control after the redraw replaced every element.
 * @module views/focusKeys
 */

/** What each kind of control's key starts with. */
export const FOCUS_KEY_PREFIXES = Object.freeze({
  openEvent: "open",
  openGroup: "group",
  tagFilter: "tag",
  subscribe: "subscribe",
});

/** Key of the list's "Load more" button (there is only one). */
export const LOAD_MORE_FOCUS_KEY = "load-more";

/** Joins a key's prefix and its parts. */
const FOCUS_KEY_SEPARATOR = ":";

/** The attribute focus keys are stored in (dataset.focusKey). */
const FOCUS_KEY_SELECTOR = "[data-focus-key]";

/**
 * Join a prefix and parts into one key.
 * @param {string} prefix - one of FOCUS_KEY_PREFIXES
 * @param {...string} parts - what tells this control apart (event URI, tag)
 * @returns {string} - e.g. "tag:at://…:music"
 */
const buildFocusKey = (prefix, ...parts) =>
  [prefix, ...parts].join(FOCUS_KEY_SEPARATOR);

/**
 * Key of the button that opens an event (its card title).
 * @param {string} eventUri - the event's AT URI
 * @returns {string} - the focus key
 */
export const openEventFocusKey = (eventUri) =>
  buildFocusKey(FOCUS_KEY_PREFIXES.openEvent, eventUri);

/**
 * Key of the button on an event's card that opens the event's group page.
 * @param {string} eventUri - the event's AT URI
 * @returns {string} - the focus key
 */
export const openGroupFocusKey = (eventUri) =>
  buildFocusKey(FOCUS_KEY_PREFIXES.openGroup, eventUri);

/**
 * Key of one tag chip on one event's card.
 * @param {string} eventUri - the event's AT URI
 * @param {string} tag - the tag
 * @returns {string} - the focus key
 */
export const tagFilterFocusKey = (eventUri, tag) =>
  buildFocusKey(FOCUS_KEY_PREFIXES.tagFilter, eventUri, tag);

/**
 * Key of an event card's Subscribe button.
 * @param {string} eventUri - the event's AT URI
 * @returns {string} - the focus key
 */
export const subscribeFocusKey = (eventUri) =>
  buildFocusKey(FOCUS_KEY_PREFIXES.subscribe, eventUri);

/**
 * The focus key of the focused element, if it has one.
 * @param {Document} [ownerDocument] - the page (injected for tests)
 * @returns {string|undefined} - the key, or undefined
 */
export const readFocusedKey = (ownerDocument = document) =>
  ownerDocument.activeElement?.dataset?.focusKey;

/**
 * Focus the control under `root` that carries `focusKey`, when there is one. Keys are
 * compared as text (not put in a CSS selector), so any URI or tag is safe.
 * @param {ParentNode} root - where to look
 * @param {string|undefined} focusKey - from readFocusedKey before the redraw
 * @returns {void}
 */
export function restoreFocusByKey(root, focusKey) {
  if (!focusKey) return;
  [...root.querySelectorAll(FOCUS_KEY_SELECTOR)]
    .find((focusable) => focusable.dataset.focusKey === focusKey)
    ?.focus();
}
