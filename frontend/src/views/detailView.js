/**
 * Event detail pane: replaces the big map while an event is open (#14). Shows everything
 * about one event (when, where, what, who) plus a small pin map and the action slots for
 * Subscribe (#19), host Edit/Delete (#9), Get directions (#21) and Add to calendar (#22).
 *
 * Every event is read through the app.communitymap.event lexicon, the schema of an event
 * record (lexicon/eventView.js):
 * the view renders a sanitized "display event", and records that break the lexicon are
 * shown best-effort with a warning instead of being trusted blindly.
 * @module views/detailView
 */
import {
  canAddToCalendar,
  downloadIcsFile,
  googleCalendarUrl,
} from "../events/calendarExport.js";
import { directionLinks, osmUrl } from "../events/directions.js";
import { createElementTree, safeHttpUrl } from "../dom.js";
import { blueskyProfileUrl } from "../events/eventLinks.js";
import { formatDateTime, formatEventWhen } from "../events/eventFormat.js";
import { displayStatus, isEnded, isUpdated } from "../events/eventStatus.js";
import {
  isEventUri,
  isPlainObject,
  toDisplayEvent,
} from "../lexicon/eventView.js";
import { shareUrl } from "../router.js";
import { createLazyLoader, runInBackground } from "../util.js";
import {
  createActionMenu,
  createMenuButton,
  createMenuLink,
} from "./actionMenu.js";
import {
  buildDeleteConfirmation,
  wireDeleteConfirmation,
} from "./deleteConfirmation.js";
import { createPinMap } from "./mapView.js";
import { renderStatusBadges } from "./statusBadges.js";
import {
  PRIVACY_NOTE_ID,
  SUBSCRIBE_LABEL,
  renderPrivacyNote,
  renderSubscribeButton,
} from "./subscribeButton.js";

/** Banner shown when an event's record does not match the lexicon. */
export const INVALID_RECORD_NOTICE =
  "Some details of this event may be missing or incorrect.";

/**
 * Loads the lexicon check (lexicon/eventIssues.js) the first time an event is shown: it
 * brings the validator (about 90 KB), which the first screen does not need.
 */
const loadEventIssueFinder = createLazyLoader(
  () => import("../lexicon/eventIssues.js"),
);

/**
 * Check an EventView's record against the event lexicon, loading the check on demand.
 * @param {object} event - the EventView shown in the pane
 * @returns {Promise<import('../lexicon/validateEvent.js').ValidationIssue[]>} - the
 *   problems found (empty when the record matches the lexicon)
 */
export async function findEventIssuesOnDemand(event) {
  const { findLexiconIssues } = await loadEventIssueFinder();
  return findLexiconIssues(event);
}

/**
 * The notice shown on an event whose record breaks the lexicon.
 * @returns {HTMLElement} - the notice paragraph
 */
const renderInvalidRecordNotice = () =>
  createElementTree(
    "p",
    { class: "notice detail__invalid" },
    INVALID_RECORD_NOTICE,
  );

/**
 * Shown on an event this browser just posted: it is already saved in the host's account,
 * but the AppView (our backend) only lists it once Jetstream has delivered it.
 */
export const PENDING_EVENT_NOTICE =
  "Published to your Bluesky repository. It can take a few seconds to appear for everyone else.";

/** "When" text for records without a usable start time. */
export const TIME_NOT_SPECIFIED = "Time not specified";

/**
 * GET /api/event statuses that mean "there is no such event": 404 for unknown records,
 * 400 for URIs the AppView rejects as malformed.
 */
const NOT_FOUND_STATUSES = new Set([400, 404]);

/**
 * Default handler for records that break the lexicon: log them so developers can see
 * which field is wrong, while users still get the best-effort page.
 * @param {string} uri - the event's AT URI
 * @param {import('../lexicon/eventView.js').ValidationIssue[]} issues - what the record check found wrong
 * @returns {void} - nothing; the issues are logged
 */
const warnInvalidRecord = (uri, issues) =>
  console.warn(`Event ${uri} does not match the lexicon:`, issues);

/**
 * @typedef {{canEdit?: boolean, subscribed?: boolean, ended?: boolean,
 *   onToggleSubscribe?: (event: object) => void, onEdit?: (event: object) => void,
 *   onDelete?: (event: object) => void,
 *   onCopyCoordinates?: (coordinatesText: string) => void,
 *   onDownloadIcs?: (event: object, pageUrl: string|null) => void,
 *   pageUrlFor?: (eventUri: string) => string|null}} ActionOpts
 *   `onCopyCoordinates` copies "lat, lng" (no Copy coordinates item without it);
 *   `onDownloadIcs` saves the .ics file (default: downloadIcsFile); `pageUrlFor` gives
 *   the link back to an event that calendar entries carry (default: router.shareUrl).
 */

/** Ids of the action menus' panels (one event is shown at a time). */
const DIRECTIONS_MENU_ID = "detail-directions-menu";
const CALENDAR_MENU_ID = "detail-calendar-menu";

/**
 * @typedef {ActionOpts & {stale?: boolean, now?: Date, locale?: string, timeZone?: string,
 *   onClose?: () => void, onCopyLink?: (uri: string) => void,
 *   lexiconIssues?: import('../lexicon/validateEvent.js').ValidationIssue[]}} DetailOpts
 *   `lexiconIssues` is the result of the record check, when it has already run; left
 *   out, the article is drawn without it and applyLexiconIssues adds it later.
 */

/**
 * Toolbar with "Back" and (optionally) "Copy link".
 * @param {{onClose?: () => void, onCopyLink?: (uri: string) => void}} handlers - close the pane; copy the event's link
 * @param {string} [eventUri] omitted on the not-found page
 * @returns {HTMLElement} - the toolbar
 */
function renderToolbar({ onClose, onCopyLink }, eventUri) {
  return createElementTree(
    "div",
    { class: "detail__toolbar" },
    createElementTree(
      "button",
      { type: "button", class: "btn", onclick: () => onClose?.() },
      "← Back to map",
    ),
    eventUri &&
      onCopyLink &&
      createElementTree(
        "button",
        { type: "button", class: "btn", onclick: () => onCopyLink(eventUri) },
        "Copy link",
      ),
  );
}

/**
 * Notices under the title: "This event has ended", the "still publishing" note for an
 * event this browser just posted, the lexicon warning, and "Updated <time>" (only when
 * the event was edited).
 * @param {import('../lexicon/eventView.js').DisplayEvent} event - the event shown (sanitized display copy)
 * @param {DetailOpts} options - the pane's options and callbacks
 * @param {boolean} ended - whether the event is over
 * @returns {(HTMLElement|false)[]} - the notices (false entries are skipped)
 */
const renderHeaderNotices = (event, options, ended) => [
  ended &&
    createElementTree(
      "p",
      { class: "notice detail__ended", role: "status" },
      "This event has ended",
    ),
  event.pending &&
    createElementTree(
      "p",
      { class: "hint detail__pending", role: "status" },
      PENDING_EVENT_NOTICE,
    ),
  options.lexiconIssues?.length > 0 && renderInvalidRecordNotice(),
  isUpdated(event) &&
    createElementTree(
      "p",
      { class: "detail__updated muted" },
      "Updated ",
      createElementTree(
        "time",
        { datetime: event.updatedAt },
        formatDateTime(event.updatedAt, options),
      ),
    ),
];

/**
 * Header: status badges, title, and the notices from renderHeaderNotices.
 * @param {import('../lexicon/eventView.js').DisplayEvent} event - the event shown (sanitized display copy)
 * @param {DetailOpts} options - the pane's options and callbacks
 * @returns {HTMLElement} - the header: title, status badges and notices
 */
function renderHeader(event, options) {
  const ended = isEnded(event, options.now);
  return createElementTree(
    "header",
    { class: "detail__header" },
    createElementTree(
      "div",
      { class: "card__badges" },
      ...renderStatusBadges(displayStatus(event, ended)),
      options.stale &&
        createElementTree("span", { class: "badge" }, "Saved copy"),
    ),
    createElementTree(
      "h2",
      { id: "detail-title", class: "detail__title", tabindex: "-1" },
      event.name,
    ),
    renderHeaderNotices(event, options, ended),
  );
}

/**
 * "When" value in local time. Falls back gracefully when the record's times are unusable:
 * no start → TIME_NOT_SPECIFIED; a start but no end → just the start.
 * @param {import('../lexicon/eventView.js').DisplayEvent} event - the event shown (sanitized display copy)
 * @param {DetailOpts} options - the pane's options and callbacks
 * @returns {HTMLElement} - the time line
 */
function renderWhen(event, options) {
  if (!event.startsAt)
    return createElementTree(
      "span",
      { class: "detail__when muted" },
      TIME_NOT_SPECIFIED,
    );
  const text = event.endsAt
    ? formatEventWhen(event.startsAt, event.endsAt, options)
    : formatDateTime(event.startsAt, options);
  return createElementTree(
    "time",
    { datetime: event.startsAt, class: "detail__when" },
    text,
  );
}

/**
 * Location: name (linked to OpenStreetMap when possible) and address on its own line.
 * @param {import('../lexicon/eventView.js').DisplayEvent} event - the event shown (sanitized display copy)
 * @returns {HTMLElement[]} - the place name, address and map link
 */
function renderLocation(event) {
  const href = osmUrl(event);
  const name = event.location.name || "Location not specified";
  return [
    href
      ? createElementTree(
          "a",
          { href, target: "_blank", rel: "noopener noreferrer" },
          name,
        )
      : createElementTree("span", null, name),
    event.location.address &&
      createElementTree(
        "span",
        { class: "detail__address muted" },
        event.location.address,
      ),
  ];
}

/**
 * Group label. For lexicon strongRefs the group record's URI is kept on the element
 * (data-group-uri) so #17 can swap the placeholder label for the group's real name.
 * @param {import('../lexicon/eventView.js').DisplayGroup} group - the event's group
 * @returns {HTMLElement} - the group line
 */
const renderGroup = (group) =>
  createElementTree(
    "span",
    {
      class: "detail__group",
      dataset: group.uri ? { groupUri: group.uri } : null,
    },
    group.label,
  );

/**
 * Host handle linked to their Bluesky profile.
 * @param {import('../lexicon/eventView.js').DisplayEvent} event - the event shown (sanitized display copy)
 * @returns {HTMLElement|string} - a link to the host's Bluesky profile, or plain text
 */
function renderHost(event) {
  const label = event.authorHandle
    ? `@${event.authorHandle}`
    : event.authorDid || "Unknown";
  const href = blueskyProfileUrl(event.authorHandle, event.authorDid);
  return href
    ? createElementTree(
        "a",
        {
          href,
          target: "_blank",
          rel: "noopener noreferrer",
          class: "detail__host",
        },
        label,
      )
    : label;
}

/**
 * Definition list of the key facts (when / where / group / host).
 * @param {import('../lexicon/eventView.js').DisplayEvent} event - the event shown (sanitized display copy)
 * @param {DetailOpts} options - the pane's options and callbacks
 * @returns {HTMLElement} - the facts list (when, where, group, host)
 */
function renderFacts(event, options) {
  const fact = (term, ...value) => [
    createElementTree("dt", null, term),
    createElementTree("dd", null, ...value),
  ];
  return createElementTree(
    "dl",
    { class: "detail__facts" },
    fact("When", renderWhen(event, options)),
    fact("Where", ...renderLocation(event)),
    event.group && fact("Group", renderGroup(event.group)),
    fact("Host", renderHost(event)),
  );
}

/**
 * Read-only tag list.
 * @param {string[]} [tags] - the event's tags
 * @returns {HTMLElement|null} - the tag list, or null when there are none
 */
const renderTags = (tags) =>
  tags?.length
    ? createElementTree(
        "ul",
        { class: "chips detail__tags", "aria-label": "Tags" },
        tags.map((tag) =>
          createElementTree("li", { class: "chip chip--static" }, `#${tag}`),
        ),
      )
    : null;

/**
 * Subscribe slot (#19): the shared toggle (views/subscribeButton.js), or a disabled
 * placeholder when no handler is wired. Hidden for ended events unless already subscribed.
 * @param {object} event EventView (handed to the handler, so the subscription gets its cid)
 * @param {ActionOpts} options - the subscription state and toggle callback
 * @returns {HTMLElement|null} - the button, or null when hidden
 */
function renderSubscribe(event, options) {
  if (options.ended && !options.subscribed) return null;
  if (!options.onToggleSubscribe)
    return createElementTree(
      "button",
      {
        type: "button",
        class: "btn",
        disabled: true,
        title: "Subscriptions are unavailable",
      },
      SUBSCRIBE_LABEL,
    );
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
 * @param {import('../lexicon/eventView.js').DisplayEvent} view - the sanitized event
 * @param {ActionOpts} options - onCopyCoordinates adds the "Copy coordinates" item
 * @returns {HTMLElement|null} - the menu, or null
 */
function renderDirectionsMenu(view, options) {
  const links = directionLinks(view);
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
 * @param {import('../lexicon/eventView.js').DisplayEvent} view - the sanitized event
 * @param {ActionOpts} options - ended, and the download / page-link handlers
 * @returns {HTMLElement|null} - the menu, or null
 */
function renderCalendarMenu(view, options) {
  if (!canAddToCalendar(view, Boolean(options.ended))) return null;
  const pageUrl = view.uri ? (options.pageUrlFor ?? shareUrl)(view.uri) : null;
  const downloadIcs =
    options.onDownloadIcs ??
    ((event, eventPageUrl) =>
      downloadIcsFile(event, { pageUrl: eventPageUrl }));
  return createActionMenu({
    label: "Add to calendar",
    menuId: CALENDAR_MENU_ID,
    items: [
      createMenuButton("Download .ics", () => downloadIcs(view, pageUrl)),
      createMenuLink("Google Calendar", googleCalendarUrl(view, { pageUrl })),
    ],
    slot: "calendar",
  });
}

/**
 * The directions and calendar actions, read from the sanitized event.
 * @param {object} event - the EventView
 * @param {ActionOpts} options - the action options
 * @returns {HTMLElement[]} - the menus that apply to this event
 */
const renderTripActions = (event, options) => {
  const view = toDisplayEvent(event);
  return [
    renderDirectionsMenu(view, options),
    renderCalendarMenu(view, options),
  ].filter(Boolean);
};

/** Id of the delete confirmation's question (labels its alertdialog). */
const DETAIL_DELETE_TITLE_ID = "detail-delete-title";

/**
 * Host-only Edit / Delete slot (#9). Edit opens the existing compose modal in edit mode;
 * Delete first shows an in-page confirmation, and only "Confirm delete" calls onDelete.
 * @param {object} event - the event shown
 * @param {ActionOpts} options - edit rights and the Edit / Delete callbacks
 * @returns {HTMLElement[]} - Edit, Delete and the (hidden) confirmation, or none
 */
function renderHostActions(event, options) {
  if (!options.canEdit) return [];
  const editButton = createElementTree(
    "button",
    {
      type: "button",
      class: "btn",
      dataset: { action: "edit" },
      onclick: () => options.onEdit?.(event),
    },
    "Edit",
  );
  const deleteButton = createElementTree(
    "button",
    { type: "button", class: "btn btn--danger", dataset: { action: "delete" } },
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
 * @param {ActionOpts} [options] - the action options and callbacks
 * @returns {HTMLElement[]} - the action buttons and menus
 */
export const renderActions = (event, options = {}) =>
  [
    renderSubscribe(event, options),
    ...renderTripActions(event, options),
    ...renderHostActions(event, options),
  ].filter(Boolean);

/**
 * Announcements, newest first.
 * @param {{text: string, createdAt: string}[]} [updates] - the host's announcements
 * @param {DetailOpts} options - the pane's options and callbacks
 * @returns {HTMLElement} - the announcements section
 */
function renderUpdates(updates = [], options = {}) {
  const sorted = [...updates].sort(
    (firstUpdate, secondUpdate) =>
      Date.parse(secondUpdate.createdAt) - Date.parse(firstUpdate.createdAt),
  );
  const updateItems = sorted.map((update) =>
    createElementTree(
      "li",
      null,
      createElementTree(
        "time",
        { datetime: update.createdAt, class: "muted" },
        formatDateTime(update.createdAt, options),
      ),
      createElementTree("p", null, update.text),
    ),
  );
  return createElementTree(
    "section",
    { class: "detail__section", "aria-labelledby": "detail-updates" },
    createElementTree("h3", { id: "detail-updates" }, "Updates"),
    updateItems.length
      ? createElementTree("ol", { class: "updates" }, updateItems)
      : createElementTree("p", { class: "muted" }, "No announcements yet."),
  );
}

/**
 * Render the full detail article for an event. The `.detail__map` container is filled in
 * by the controller (the map needs Leaflet). Display fields come from the sanitized
 * display event; the action buttons receive the original EventView, so Edit / Delete
 * hand the host's real record to the compose modal.
 * @param {object} event EventView & {updates}
 * @param {DetailOpts} [options] - the pane's options and callbacks
 * @returns {HTMLElement} - the article
 */
export function renderDetail(event, options = {}) {
  const view = toDisplayEvent(event);
  const sourceLink = safeHttpUrl(view.sourceUrl);
  const ended = isEnded(view, options.now);
  return createElementTree(
    "article",
    {
      class: "detail",
      "aria-labelledby": "detail-title",
      dataset: {
        ...(view.uri ? { uri: view.uri } : {}),
        ...(Array.isArray(options.lexiconIssues)
          ? { lexiconValid: String(options.lexiconIssues.length === 0) }
          : {}),
      },
    },
    renderToolbar(options, view.uri),
    renderHeader(view, options),
    renderFacts(view, options),
    renderTags(view.tags),
    createElementTree(
      "div",
      { class: "detail__actions" },
      renderActions(event, { ...options, ended }),
    ),
    options.onToggleSubscribe && !ended && renderPrivacyNote(),
    createElementTree("div", {
      class: "detail__map",
      "aria-label": "Event location map",
    }),
    view.description &&
      createElementTree("p", { class: "detail__desc" }, view.description),
    sourceLink &&
      createElementTree(
        "p",
        null,
        createElementTree(
          "a",
          { href: sourceLink, target: "_blank", rel: "noopener noreferrer" },
          "Event page",
        ),
      ),
    renderUpdates(view.updates, options),
  );
}

/**
 * Add the record check's result to an article drawn without it: record it on the
 * article (data-lexicon-valid) and, when the record breaks the lexicon, show the notice
 * under the title (before "Updated ..."), as renderDetail would have.
 * @param {HTMLElement} article - from renderDetail
 * @param {import('../lexicon/validateEvent.js').ValidationIssue[]} issues - the
 *   problems found (empty when the record is valid)
 * @returns {void}
 */
export function applyLexiconIssues(article, issues) {
  if (!article || !Array.isArray(issues)) return;
  article.dataset.lexiconValid = String(issues.length === 0);
  const header = article.querySelector(".detail__header");
  if (!issues.length || !header || header.querySelector(".detail__invalid"))
    return;
  header.insertBefore(
    renderInvalidRecordNotice(),
    header.querySelector(".detail__updated"),
  );
}

/**
 * Friendly page for unknown / deleted / malformed event links.
 * @param {{onClose?: () => void}} [options] - closes the pane
 * @returns {HTMLElement} - the not-found page
 */
export const renderNotFound = (options = {}) =>
  createElementTree(
    "article",
    { class: "detail detail--missing", "aria-labelledby": "detail-title" },
    renderToolbar(options),
    createElementTree(
      "h2",
      { id: "detail-title", class: "detail__title", tabindex: "-1" },
      "Event not found",
    ),
    createElementTree(
      "p",
      null,
      "This event may have been deleted, or the link may be mistyped.",
    ),
    createElementTree(
      "button",
      {
        type: "button",
        class: "btn btn--primary",
        onclick: () => options.onClose?.(),
      },
      "Browse all events",
    ),
  );

/**
 * Error page for failures other than "not found" (offline, server error).
 * @param {{onClose?: () => void, onRetry?: () => void}} options - closes the pane; retries the load
 * @returns {HTMLElement} - the error page
 */
const renderLoadError = (options) =>
  createElementTree(
    "article",
    { class: "detail detail--error", "aria-labelledby": "detail-title" },
    renderToolbar(options),
    createElementTree(
      "h2",
      { id: "detail-title", class: "detail__title", tabindex: "-1" },
      "Could not load this event",
    ),
    createElementTree(
      "p",
      { role: "alert" },
      "Check your connection and try again.",
    ),
    createElementTree(
      "button",
      { type: "button", class: "btn", onclick: () => options.onRetry?.() },
      "Try again",
    ),
  );

/**
 * @typedef {{api: {getEvent(uri: string): Promise<{data: object, stale: boolean}>},
 *   findEvent?: (uri: string) => object|null, canEdit?: (event: object) => boolean,
 *   isSubscribed?: (uri: string) => boolean, onToggleSubscribe?: (event: object) => void,
 *   onEdit?: (event: object) => void, onDelete?: (event: object) => void, onClose?: () => void,
 *   onCopyLink?: (uri: string) => void,
 *   onCopyCoordinates?: (coordinatesText: string) => void,
 *   onDownloadIcs?: (event: object, pageUrl: string|null) => void,
 *   pageUrlFor?: (eventUri: string) => string|null,
 *   mapConfig?: import('../config.js').MapConfig,
 *   pinMapFactory?: (root: HTMLElement) => ReturnType<typeof createPinMap>,
 *   now?: () => Date, onInvalidRecord?: (uri: string,
 *   issues: import('../lexicon/validateEvent.js').ValidationIssue[]) => void,
 *   findEventIssues?: (event: object) =>
 *   Promise<import('../lexicon/validateEvent.js').ValidationIssue[]>}} DetailDeps
 *   `findEventIssues` checks a record against the lexicon (default: loads the check on
 *   first use, findEventIssuesOnDemand).
 */

/**
 * Make sure a fetched EventView carries a URI: when the AppView leaves `uri` off, fall
 * back to the URI that was requested, so "Copy link" and subscriptions keep working.
 * @param {object} eventView - the EventView the AppView returned
 * @param {string} requestedUri - the AT URI that was asked for
 * @returns {object} - the EventView, carrying the requested URI
 */
const withRequestedUri = (eventView, requestedUri) =>
  typeof eventView.uri === "string"
    ? eventView
    : { ...eventView, uri: requestedUri };

/**
 * Create the detail pane controller.
 *
 * Loading strategy (good on poor Wi-Fi): render the copy already in the feed immediately
 * (`findEvent`), then refresh from GET /api/event for the full record + announcements.
 * If that request fails, an event opened from the feed stays rendered from the feed copy,
 * while a deep link with no feed copy shows "Could not load".
 *
 * Only at:// URIs of app.communitymap.event records are fetched; anything else shows
 * "Event not found" without a request. An event is shown first and checked against the
 * lexicon after (the check loads on demand); records that break it get a notice, are
 * reported to `onInvalidRecord` (default: console.warn), and stay rendered best-effort.
 * @param {HTMLElement} root - the pane the event is drawn in
 * @param {DetailDeps} dependencies - the view's services and callbacks
 * @returns {{open(uri: string|null): Promise<void>, close(): void, refreshActions(): void,
 *   readonly currentUri: string|null, readonly currentEvent: object|null}} - the view
 */
export function createDetailView(root, dependencies) {
  const {
    api,
    findEvent = () => null,
    pinMapFactory = (container) =>
      createPinMap(container, { config: dependencies.mapConfig }),
    now = () => new Date(),
    onInvalidRecord = warnInvalidRecord,
    findEventIssues = findEventIssuesOnDemand,
  } = dependencies;
  let displayed = null; // {uri, event, stale}
  let pinMap = null;
  let loadSequence = 0;

  /**
   * Per-render action options derived from the latest app state.
   * @param {object} event - the EventView shown
   * @returns {ActionOpts} - its edit rights, subscription state and callbacks
   */
  const actionOpts = (event) => ({
    canEdit: Boolean(dependencies.canEdit?.(event)),
    subscribed: Boolean(dependencies.isSubscribed?.(event.uri)),
    ended: isEnded(event, now()),
    onToggleSubscribe: dependencies.onToggleSubscribe,
    onEdit: dependencies.onEdit,
    onDelete: dependencies.onDelete,
    onCopyCoordinates: dependencies.onCopyCoordinates,
    onDownloadIcs: dependencies.onDownloadIcs,
    pageUrlFor: dependencies.pageUrlFor,
  });

  /**
   * Swap the pane content, releasing the old pin map; optionally focus the title.
   * @param {HTMLElement} node - the new content
   * @param {{focus?: boolean}} [mountOptions] - focus: move focus to the title (default)
   * @returns {void} - nothing; the pane is replaced in place
   */
  function mount(node, { focus = true } = {}) {
    pinMap?.destroy();
    pinMap = null;
    root.replaceChildren(node);
    if (focus) node.querySelector("#detail-title")?.focus();
  }

  /**
   * Check a shown event against the lexicon, then report problems and mark the article
   * (if it is still on screen). The event stays rendered whatever the outcome; when the
   * check cannot load (offline before it was cached), the event is simply not marked.
   * @param {object} event - the EventView shown
   * @param {HTMLElement} article - its article in the pane
   * @returns {Promise<void>} - resolves once the check is done
   */
  async function checkShownRecord(event, article) {
    let issues;
    try {
      issues = await findEventIssues(event);
    } catch {
      return;
    }
    if (issues.length) onInvalidRecord(event.uri, issues);
    if (root.contains(article)) applyLexiconIssues(article, issues);
  }

  /**
   * Render an event (and its pin map), then check its record.
   * @param {object} event - the EventView to show
   * @param {boolean} stale - true when it came from the offline cache
   * @param {{focus?: boolean}} options - focus: move focus to the title
   * @returns {Promise<void>} - resolves once the record check is done
   */
  function showEvent(event, stale, options) {
    displayed = { uri: event.uri, event, stale };
    const article = renderDetail(event, {
      stale,
      now: now(),
      onClose: dependencies.onClose,
      onCopyLink: dependencies.onCopyLink,
      ...actionOpts(event),
    });
    mount(article, options);
    pinMap = pinMapFactory(article.querySelector(".detail__map"));
    pinMap.show(toDisplayEvent(event)).catch(() => {
      /* createPinMap renders its own error notice */
    });
    return checkShownRecord(event, article);
  }

  const showMissing = () => {
    displayed = null;
    mount(renderNotFound({ onClose: dependencies.onClose }));
  };

  /**
   * Apply the GET /api/event result (or failure) for the current open() call.
   * @param {{data?: object, stale?: boolean, error?: {status?: number}}} [result] - the
   *   response, or the error it failed with
   * @param {string} uri - the AT URI that was opened
   * @param {object|null} cached - the feed's copy of the event, if any
   * @returns {Promise<void>|void} - the record check of a shown event, if one started
   */
  function settle({ data: fetchedEvent, stale, error } = {}, uri, cached) {
    const notFound = NOT_FOUND_STATUSES.has(error?.status);
    // An event this browser just posted is not indexed yet, so the AppView answers 404:
    // keep showing the local copy (with its "still publishing" note) instead.
    if (notFound && cached?.pending === true)
      return showEvent(cached, false, {
        focus: root.contains(document.activeElement),
      });
    if (notFound || (!error && !isPlainObject(fetchedEvent)))
      return showMissing();
    if (!error) {
      const focus = !cached || root.contains(document.activeElement);
      return showEvent(withRequestedUri(fetchedEvent, uri), stale, { focus });
    }
    if (cached)
      return showEvent(cached, true, {
        focus: root.contains(document.activeElement),
      });
    mount(
      renderLoadError({
        onClose: dependencies.onClose,
        onRetry: () => open(uri),
      }),
    );
  }

  /**
   * Open an event by AT URI. `null` (a malformed link) or a URI that is not an
   * app.communitymap.event record shows "Event not found".
   * @param {string|null} uri - the event's AT URI, or null for a malformed link
   * @returns {Promise<void>} - resolves once the event (or a notice) is shown
   */
  async function open(uri) {
    const sequence = ++loadSequence;
    if (!isEventUri(uri)) return showMissing();
    displayed = { uri, event: null, stale: false };
    const cached = findEvent(uri);
    if (cached)
      runInBackground(
        showEvent(cached, false, { focus: true }),
        "Checking the event record",
      );
    else
      mount(
        createElementTree(
          "p",
          {
            id: "detail-title",
            class: "loading",
            role: "status",
            tabindex: "-1",
          },
          "Loading event…",
        ),
      );
    let result;
    try {
      result = await api.getEvent(uri);
    } catch (error) {
      result = { error };
    }
    if (sequence === loadSequence)
      await settle(result ?? undefined, uri, cached);
  }

  /** Re-render only the action buttons (subscription / edit rights changed). */
  function refreshActions() {
    const slot = root.querySelector(".detail__actions");
    if (!slot || !displayed?.event) return;
    const focusedAction = document.activeElement?.dataset?.action;
    slot.replaceChildren(
      ...renderActions(displayed.event, actionOpts(displayed.event)),
    );
    if (focusedAction)
      slot.querySelector(`[data-action="${focusedAction}"]`)?.focus();
  }

  /** Clear the pane and cancel any in-flight load. */
  function close() {
    loadSequence++;
    displayed = null;
    pinMap?.destroy();
    pinMap = null;
    root.replaceChildren();
  }

  return {
    open,
    close,
    refreshActions,
    get currentUri() {
      return displayed?.uri ?? null;
    },
    get currentEvent() {
      return displayed?.event ?? null;
    },
  };
}
