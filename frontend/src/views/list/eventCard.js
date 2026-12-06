/**
 * One event card, as shown in the event list and on the My subscriptions page: status
 * badges, title (opens the event), time, place and distance, group, tag chips and the
 * Subscribe toggle.
 * @module views/list/eventCard
 */
import { createElementTree } from "../../dom.js";
import { osmUrl } from "../../events/directions.js";
import { formatDistance, formatTimeWindow } from "../../events/eventFormat.js";
import { displayStatus, isEnded, isUpdated } from "../../events/eventStatus.js";
import { describeGroup } from "../../lexicon/eventView.js";
import {
  openEventFocusKey,
  openGroupFocusKey,
  subscribeFocusKey,
  tagFilterFocusKey,
} from "../focusKeys.js";
import { renderGroupLabel } from "../group/groupLink.js";
import { renderStatusBadges } from "../statusBadges.js";
import { renderSubscribeButton } from "../subscribeButton.js";

/**
 * @typedef {{onOpen?: (uri: string) => void, onTagClick?: (tag: string) => void,
 *   onOpenGroup?: (groupUri: string) => void,
 *   onToggleSubscribe?: (event: object) => void, activeTags?: string[],
 *   subscribed?: Set<string>, locale?: string, timeZone?: string, now?: Date,
 *   idPrefix?: string}} CardOptions
 * `idPrefix` keeps element ids unique when the same event is shown in two places at once
 * (e.g. the feed and My subscriptions); it defaults to CARD_ID_PREFIX.
 */

/** Default prefix of card title ids. */
export const CARD_ID_PREFIX = "event";

/** Link text for a place that can be mapped but has no name. */
const UNNAMED_PLACE_LINK_TEXT = "Map";

/** Multiplier of the 31-based string hash (as in Java's String.hashCode). */
const HASH_MULTIPLIER = 31;
/** Radix of the id text: digits plus lowercase letters. */
const HASH_ID_RADIX = 36;

/**
 * Short, stable id for a string (used to build unique element ids from event URIs).
 * Math.imul keeps the multiply in 32-bit space and `>>> 0` wraps the running hash to
 * an unsigned 32-bit integer, so long inputs never lose precision.
 * @param {unknown} value - text to hash, typically an event URI
 * @returns {string} - base-36 digits; "0" for an empty or non-string input
 */
export function hashId(value) {
  const text = typeof value === "string" ? value : "";
  let hash = 0;
  // An index loop, not for…of: for…of walks code points, but the hash is defined over
  // UTF-16 code units (charCodeAt), so ids already in use stay the same.
  for (let index = 0; index < text.length; index++)
    hash = (Math.imul(hash, HASH_MULTIPLIER) + text.charCodeAt(index)) >>> 0;
  return hash.toString(HASH_ID_RADIX);
}

/**
 * The status badges, plus "Updated" for an edited event.
 * @param {object} event - an EventView
 * @param {boolean} ended - whether the event is over
 * @returns {HTMLElement} - the badge row
 */
export const renderCardBadges = (event, ended) =>
  createElementTree(
    "div",
    { class: "card__badges" },
    ...renderStatusBadges(displayStatus(event, ended)),
    isUpdated(event) &&
      createElementTree("span", { class: "badge badge--updated" }, "Updated"),
  );

/**
 * The card's heading: a button that opens the event.
 * @param {object} event - an EventView
 * @param {string} titleId - the heading's id (labels the card)
 * @param {((uri: string) => void)|undefined} onOpen - opens the event's detail pane
 * @returns {HTMLElement} - the heading
 */
export const renderCardTitle = (event, titleId, onOpen) =>
  createElementTree(
    "h3",
    { class: "card__title", id: titleId },
    createElementTree(
      "button",
      {
        type: "button",
        class: "linklike",
        dataset: { focusKey: openEventFocusKey(event.uri) },
        onclick: () => onOpen?.(event.uri),
      },
      event.name,
    ),
  );

/**
 * When the event runs.
 * @param {object} event - an EventView
 * @param {CardOptions} options - the locale, time zone and current time to format with
 * @returns {HTMLElement} - the time line
 */
export const renderCardTime = (event, options) =>
  createElementTree(
    "p",
    { class: "card__time" },
    createElementTree(
      "time",
      { datetime: event.startsAt },
      formatTimeWindow(event.startsAt, event.endsAt, options),
    ),
  );

/**
 * Where the event is (linked to OpenStreetMap when it can be located) and, after a
 * "Near me" search, how far away it is.
 * @param {object} event - an EventView
 * @returns {HTMLElement} - the location line
 */
export function renderCardLocation(event) {
  const mapLink = osmUrl(event);
  const distance = formatDistance(event.distanceKm);
  return createElementTree(
    "p",
    { class: "card__location" },
    mapLink
      ? createElementTree(
          "a",
          { href: mapLink, target: "_blank", rel: "noopener noreferrer" },
          event.location?.name || UNNAMED_PLACE_LINK_TEXT,
        )
      : event.location?.name,
    distance &&
      createElementTree("span", { class: "card__distance" }, ` · ${distance}`),
  );
}

/**
 * Group line on a card: the group's name (#17), which opens the group's page when the
 * card has an onOpenGroup handler. The group record's URI is kept on the element
 * (data-group-uri).
 * @param {object} event - an EventView (its `group` strongRef and `groupName`)
 * @param {CardOptions} [options] - the group link's handler
 * @returns {HTMLElement|null} - the group line, or null when there is no group
 */
export function renderCardGroup(event, { onOpenGroup } = {}) {
  const group = describeGroup(event?.group, event?.groupName);
  if (!group) return null;
  return createElementTree(
    "p",
    { class: "card__group", dataset: { groupUri: group.uri } },
    renderGroupLabel(group, {
      onOpenGroup,
      focusKey: openGroupFocusKey(event.uri),
    }),
  );
}

/**
 * One tag chip: pressing it filters the list by that tag.
 * @param {string} eventUri - the card's event (keeps the chip's focus key unique)
 * @param {string} tag - the tag
 * @param {CardOptions} options - the active tags and the tag click handler
 * @returns {HTMLElement} - the list item
 */
const renderCardTag = (eventUri, tag, { activeTags = [], onTagClick }) =>
  createElementTree(
    "li",
    null,
    createElementTree(
      "button",
      {
        type: "button",
        class: "chip",
        "aria-pressed": String(activeTags.includes(tag)),
        "aria-label": `Filter by tag ${tag}`,
        dataset: { focusKey: tagFilterFocusKey(eventUri, tag) },
        onclick: () => onTagClick?.(tag),
      },
      `#${tag}`,
    ),
  );

/**
 * The event's tags as filter chips.
 * @param {object} event - an EventView
 * @param {CardOptions} options - the active tags and the tag click handler
 * @returns {HTMLElement|null} - the chip list, or null when the event has no tags
 */
export function renderCardTags(event, options) {
  if (!Array.isArray(event.tags) || !event.tags.length) return null;
  return createElementTree(
    "ul",
    { class: "chips", "aria-label": "Tags" },
    event.tags.map((tag) => renderCardTag(event.uri, tag, options)),
  );
}

/**
 * The card's action row: the Subscribe toggle.
 * @param {object} event - an EventView
 * @param {boolean} ended - whether the event is over
 * @param {CardOptions} options - the subscribed URIs and the toggle handler
 * @returns {HTMLElement} - the action row
 */
export const renderCardActions = (
  event,
  ended,
  { subscribed = new Set(), onToggleSubscribe },
) =>
  createElementTree(
    "div",
    { class: "card__actions" },
    renderSubscribeButton(event, {
      subscribed: subscribed.has(event.uri),
      ended,
      variant: "plain",
      dataset: { focusKey: subscribeFocusKey(event.uri) },
      onToggle: onToggleSubscribe,
    }),
  );

/** What a click on a card does itself, instead of opening the event. */
const CARD_CONTROLS_SELECTOR = "a, button";

/**
 * A click anywhere on a card opens its event (#13), except on its own links and
 * buttons, and except when it ends selecting text.
 * @param {MouseEvent} clickEvent - the click
 * @param {string} uri - the card's event
 * @param {((uri: string) => void)|undefined} onOpen - opens the event's detail pane
 * @returns {void}
 */
function openFromCard(clickEvent, uri, onOpen) {
  if (clickEvent.target.closest?.(CARD_CONTROLS_SELECTOR)) return;
  if (globalThis.getSelection?.()?.toString()) return;
  onOpen?.(uri);
}

/**
 * Render one event card.
 * @param {object} event - an EventView
 * @param {CardOptions} [options] - the current time, locale and subscription details
 * @returns {HTMLElement} - the card
 */
export function renderCard(event, options = {}) {
  const idPrefix = options.idPrefix ?? CARD_ID_PREFIX;
  const titleId = `${idPrefix}-${hashId(event.uri)}`;
  const ended = isEnded(event, options.now);
  return createElementTree(
    "article",
    {
      class: "card",
      "aria-labelledby": titleId,
      dataset: { uri: event.uri },
      onclick: (clickEvent) =>
        openFromCard(clickEvent, event.uri, options.onOpen),
    },
    renderCardBadges(event, ended),
    renderCardTitle(event, titleId, options.onOpen),
    renderCardTime(event, options),
    renderCardLocation(event),
    renderCardGroup(event, options),
    renderCardTags(event, options),
    renderCardActions(event, ended, options),
  );
}
