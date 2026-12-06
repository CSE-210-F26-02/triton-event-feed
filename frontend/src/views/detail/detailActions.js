/**
 * The detail pane's action slots, in order: Subscribe (#19), Get directions (#21), Add to
 * calendar (#22), and the host's Edit / Delete (#9).
 * @module views/detail/detailActions
 */
import {
  canAddToCalendar,
  downloadIcsFile,
  googleCalendarUrl,
} from "../../events/calendarExport.js";
import { directionLinks } from "../../events/directions.js";
import { createElementTree } from "../../dom.js";
import { toDisplayEvent } from "../../lexicon/eventView.js";
import { shareUrl } from "../../router.js";
import {
  createActionMenu,
  createMenuButton,
  createMenuLink,
} from "../actionMenu.js";
import {
  buildDeleteConfirmation,
  wireDeleteConfirmation,
} from "../deleteConfirmation.js";
import {
  PRIVACY_NOTE_ID,
  SUBSCRIBE_LABEL,
  renderSubscribeButton,
} from "../subscribeButton.js";
import { REQUIRES_CONNECTION_DATASET } from "../connectionRequired.js";

/**
 * @typedef {{canEdit?: boolean, subscribed?: boolean, ended?: boolean,
 *   onToggleSubscribe?: (event: object) => void, onEdit?: (event: object) => void,
 *   onDelete?: (event: object) => void,
 *   onCopyCoordinates?: (coordinatesText: string) => void,
 *   onDownloadIcs?: (event: object, pageUrl: string|null) => void,
 *   pageUrlFor?: (eventUri: string) => string|null}} ActionOptions
 *   `onCopyCoordinates` copies "lat, lng" (no Copy coordinates item without it);
 *   `onDownloadIcs` saves the .ics file (default: downloadIcsFile); `pageUrlFor` gives
 *   the link back to an event that calendar entries carry (default: router.shareUrl).
 */

/** Ids of the action menus' panels (one event is shown at a time). */
const DIRECTIONS_MENU_ID = "detail-directions-menu";
const CALENDAR_MENU_ID = "detail-calendar-menu";

/** Id of the delete confirmation's question (labels its alertdialog). */
const DETAIL_DELETE_TITLE_ID = "detail-delete-title";

/**
 * The disabled Subscribe button shown when no subscription handler is wired.
 * @returns {HTMLButtonElement} - the placeholder button
 */
const renderSubscribePlaceholder = () =>
  createElementTree(
    "button",
    {
      type: "button",
      class: "button",
      disabled: true,
      title: "Subscriptions are unavailable",
    },
    SUBSCRIBE_LABEL,
  );

/**
 * Subscribe slot (#19): the shared toggle (views/subscribeButton.js), or a disabled
 * placeholder when no handler is wired. Hidden for ended events unless already subscribed.
 * @param {object} event - the EventView (handed to the handler, so the subscription gets
 *   its cid)
 * @param {ActionOptions} options - the subscription state and toggle callback
 * @returns {HTMLElement|null} - the button, or null when hidden
 */
function renderSubscribe(event, options) {
  if (options.ended && !options.subscribed) return null;
  if (!options.onToggleSubscribe) return renderSubscribePlaceholder();
  return renderSubscribeButton(event, {
    subscribed: options.subscribed,
    ended: options.ended,
    onToggle: options.onToggleSubscribe,
    describedBy: PRIVACY_NOTE_ID,
  });
}

/**
 * "Get directions" (#21): opens the event's place in Google Maps, Apple Maps or
 * OpenStreetMap, or copies its coordinates. Not shown when the event cannot be located.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} displayEvent - the
 *   sanitized event
 * @param {ActionOptions} options - onCopyCoordinates adds the "Copy coordinates" item
 * @returns {HTMLElement|null} - the menu, or null
 */
function renderDirectionsMenu(displayEvent, options) {
  const links = directionLinks(displayEvent);
  const items = [
    links.googleMaps && createMenuLink("Google Maps", links.googleMaps),
    links.appleMaps && createMenuLink("Apple Maps", links.appleMaps),
    links.openStreetMap && createMenuLink("OpenStreetMap", links.openStreetMap),
    links.coordinatesText &&
      options.onCopyCoordinates &&
      createMenuButton("Copy coordinates", () =>
        options.onCopyCoordinates(links.coordinatesText),
      ),
  ].filter(Boolean);
  if (!items.length) return null;
  return createActionMenu({
    label: "Get directions",
    menuId: DIRECTIONS_MENU_ID,
    items,
    slot: "directions",
  });
}

/**
 * "Add to calendar" (#22): downloads an .ics file (Apple Calendar, Outlook) or opens a
 * pre-filled Google Calendar event. Not shown for ended events (#10) or events without
 * valid times.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} displayEvent - the
 *   sanitized event
 * @param {ActionOptions} options - ended, and the download / page-link handlers
 * @returns {HTMLElement|null} - the menu, or null
 */
function renderCalendarMenu(displayEvent, options) {
  if (!canAddToCalendar(displayEvent, Boolean(options.ended))) return null;
  const pageUrl = displayEvent.uri
    ? (options.pageUrlFor ?? shareUrl)(displayEvent.uri)
    : null;
  const downloadIcs =
    options.onDownloadIcs ??
    ((event, eventPageUrl) =>
      downloadIcsFile(event, { pageUrl: eventPageUrl }));
  return createActionMenu({
    label: "Add to calendar",
    menuId: CALENDAR_MENU_ID,
    items: [
      createMenuButton("Download .ics", () =>
        downloadIcs(displayEvent, pageUrl),
      ),
      createMenuLink(
        "Google Calendar",
        googleCalendarUrl(displayEvent, { pageUrl }),
      ),
    ],
    slot: "calendar",
  });
}

/**
 * The directions and calendar actions, read from the sanitized event.
 * @param {object} event - the EventView
 * @param {ActionOptions} options - the action options
 * @returns {HTMLElement[]} - the menus that apply to this event
 */
const renderTripActions = (event, options) => {
  const displayEvent = toDisplayEvent(event);
  return [
    renderDirectionsMenu(displayEvent, options),
    renderCalendarMenu(displayEvent, options),
  ].filter(Boolean);
};

/**
 * Host-only Edit / Delete slot (#9). Edit opens the existing compose modal in edit mode;
 * Delete first shows an in-page confirmation, and only "Confirm delete" calls onDelete.
 * @param {object} event - the event shown
 * @param {ActionOptions} options - edit rights and the Edit / Delete callbacks
 * @returns {HTMLElement[]} - Edit, Delete and the (hidden) confirmation, or none
 */
function renderHostActions(event, options) {
  if (!options.canEdit) return [];
  const editButton = createElementTree(
    "button",
    {
      type: "button",
      class: "button",
      dataset: { action: "edit", ...REQUIRES_CONNECTION_DATASET },
      onclick: () => options.onEdit?.(event),
    },
    "Edit",
  );
  const deleteButton = createElementTree(
    "button",
    {
      type: "button",
      class: "button button--danger",
      dataset: { action: "delete", ...REQUIRES_CONNECTION_DATASET },
    },
    "Delete",
  );
  const confirmation = buildDeleteConfirmation({
    eventName: event.name,
    titleId: DETAIL_DELETE_TITLE_ID,
  });
  wireDeleteConfirmation({
    deleteButton,
    panel: confirmation,
    onConfirm: () => options.onDelete?.(event),
  });
  return [editButton, deleteButton, confirmation];
}

/**
 * All action buttons for an event, in slot order.
 * @param {object} event - the EventView (handed to the callbacks)
 * @param {ActionOptions} [options] - the action options and callbacks
 * @returns {HTMLElement[]} - the action buttons and menus
 */
export const renderActions = (event, options = {}) =>
  [
    renderSubscribe(event, options),
    ...renderTripActions(event, options),
    ...renderHostActions(event, options),
  ].filter(Boolean);
