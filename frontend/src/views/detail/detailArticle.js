/**
 * The event detail article: everything about one event (when, where, what, who), the
 * action slots (views/detail/detailActions.js), the place for the small pin map, and the
 * host's announcements.
 *
 * Every event is read through the app.communitymap.event lexicon (lexicon/eventView.js):
 * the article shows a sanitized "display event", and records that break the lexicon are
 * shown best-effort with a warning instead of being trusted blindly.
 * @module views/detail/detailArticle
 */
import { createElementTree, safeHttpUrl } from "../../dom.js";
import { osmUrl } from "../../events/directions.js";
import { blueskyProfileUrl } from "../../events/eventLinks.js";
import { formatDateTime, formatEventWhen } from "../../events/eventFormat.js";
import { displayStatus, isEnded, isUpdated } from "../../events/eventStatus.js";
import { toDisplayEvent } from "../../lexicon/eventView.js";
import { renderGroupLabel } from "../group/groupLink.js";
import { renderStatusBadges } from "../statusBadges.js";
import { renderPrivacyNote } from "../subscribeButton.js";
import { renderActions } from "./detailActions.js";
import {
  DETAIL_TITLE_ID,
  renderDetailTitle,
  renderToolbar,
} from "./detailPages.js";

/** Banner shown when an event's record does not match the lexicon. */
export const INVALID_RECORD_NOTICE =
  "Some details of this event may be missing or incorrect.";

/**
 * Shown on an event this browser just posted: it is already saved in the host's account,
 * but the AppView (our backend) only lists it once Jetstream has delivered it.
 */
export const PENDING_EVENT_NOTICE =
  "Published to your Bluesky repository. It can take a few seconds to appear for everyone else.";

/** "When" text for records without a usable start time. */
export const TIME_NOT_SPECIFIED = "Time not specified";

/** Place-name text for records without one. */
const LOCATION_NOT_SPECIFIED = "Location not specified";

/** Class of the empty box the detail view fills with the pin map. */
export const DETAIL_MAP_CLASS = "detail__map";

/** Class of the slot holding the action buttons (refreshed on its own). */
export const DETAIL_ACTIONS_CLASS = "detail__actions";

/** Id of the announcements heading. */
const UPDATES_HEADING_ID = "detail-updates";

/** Attributes that open a link in a new tab without giving it access to this page. */
const NEW_TAB_LINK_ATTRIBUTES = Object.freeze({
  target: "_blank",
  rel: "noopener noreferrer",
});

/**
 * @typedef {import('./detailActions.js').ActionOptions & {stale?: boolean, now?: Date,
 *   locale?: string, timeZone?: string, onClose?: () => void,
 *   onCopyLink?: (uri: string) => void, onOpenGroup?: (groupUri: string) => void,
 *   lexiconIssues?: import('../../lexicon/validateEvent.js').ValidationIssue[]}}
 *   DetailOptions
 *   `lexiconIssues` is the result of the record check, when it has already run; left
 *   out, the article is drawn without it and applyLexiconIssues adds it later.
 */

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
 * "Updated <time>", shown only when the event was edited.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 * @param {DetailOptions} options - the locale and time zone to format in
 * @returns {HTMLElement|false} - the line, or false when the event was not edited
 */
const renderUpdatedNotice = (event, options) =>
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
  );

/**
 * Notices under the title: "This event has ended", the "still publishing" note for an
 * event this browser just posted, the lexicon warning, and "Updated <time>".
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 *   (sanitized display copy)
 * @param {DetailOptions} options - the pane's options and callbacks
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
  renderUpdatedNotice(event, options),
];

/**
 * Header: status badges, title, and the notices from renderHeaderNotices.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 *   (sanitized display copy)
 * @param {DetailOptions} options - the pane's options and callbacks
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
    renderDetailTitle(event.name),
    renderHeaderNotices(event, options, ended),
  );
}

/**
 * "When" value in local time. Falls back gracefully when the record's times are unusable:
 * no start → TIME_NOT_SPECIFIED; a start but no end → just the start.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 * @param {DetailOptions} options - the pane's options and callbacks
 * @returns {HTMLElement} - the time line
 */
function renderWhen(event, options) {
  if (!event.startsAt)
    return createElementTree(
      "span",
      { class: "detail__when muted" },
      TIME_NOT_SPECIFIED,
    );
  const whenText = event.endsAt
    ? formatEventWhen(event.startsAt, event.endsAt, options)
    : formatDateTime(event.startsAt, options);
  return createElementTree(
    "time",
    { datetime: event.startsAt, class: "detail__when" },
    whenText,
  );
}

/**
 * Location: name (linked to OpenStreetMap when possible) and address on its own line.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 * @returns {HTMLElement[]} - the place name and address
 */
function renderLocation(event) {
  const mapLink = osmUrl(event);
  const placeName = event.location.name || LOCATION_NOT_SPECIFIED;
  return [
    mapLink
      ? createElementTree(
          "a",
          { href: mapLink, ...NEW_TAB_LINK_ATTRIBUTES },
          placeName,
        )
      : createElementTree("span", null, placeName),
    event.location.address &&
      createElementTree(
        "span",
        { class: "detail__address muted" },
        event.location.address,
      ),
  ];
}

/**
 * The event's group (#17): its name, which opens the group's page when the pane has an
 * onOpenGroup handler. The group record's URI is kept on the element (data-group-uri).
 * @param {import('../../lexicon/eventView.js').DisplayGroup} group - the event's group
 * @param {DetailOptions} options - the group link's handler
 * @returns {HTMLElement} - the group line
 */
const renderGroup = (group, { onOpenGroup }) =>
  createElementTree(
    "span",
    { class: "detail__group", dataset: { groupUri: group.uri } },
    renderGroupLabel(group, { onOpenGroup }),
  );

/**
 * Host handle linked to their Bluesky profile.
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 * @returns {HTMLElement|string} - a link to the host's Bluesky profile, or plain text
 */
function renderHost(event) {
  const hostLabel = event.authorHandle
    ? `@${event.authorHandle}`
    : event.authorDid || "Unknown";
  const profileLink = blueskyProfileUrl(event.authorHandle, event.authorDid);
  return profileLink
    ? createElementTree(
        "a",
        {
          href: profileLink,
          ...NEW_TAB_LINK_ATTRIBUTES,
          class: "detail__host",
        },
        hostLabel,
      )
    : hostLabel;
}

/**
 * One term / value pair of the facts list.
 * @param {string} term - the fact's name, e.g. "When"
 * @param {...(HTMLElement|string|false)} value - the fact's content
 * @returns {HTMLElement[]} - the <dt> and <dd>
 */
const renderFact = (term, ...value) => [
  createElementTree("dt", null, term),
  createElementTree("dd", null, ...value),
];

/**
 * Definition list of the key facts (when / where / group / host).
 * @param {import('../../lexicon/eventView.js').DisplayEvent} event - the event shown
 * @param {DetailOptions} options - the pane's options and callbacks
 * @returns {HTMLElement} - the facts list (when, where, group, host)
 */
const renderFacts = (event, options) =>
  createElementTree(
    "dl",
    { class: "detail__facts" },
    renderFact("When", renderWhen(event, options)),
    renderFact("Where", ...renderLocation(event)),
    event.group && renderFact("Group", renderGroup(event.group, options)),
    renderFact("Host", renderHost(event)),
  );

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
 * One announcement: when it was posted and its text.
 * @param {{text: string, createdAt: string}} update - the announcement
 * @param {DetailOptions} options - the locale and time zone to format in
 * @returns {HTMLElement} - the list item
 */
const renderUpdate = (update, options) =>
  createElementTree(
    "li",
    null,
    createElementTree(
      "time",
      { datetime: update.createdAt, class: "muted" },
      formatDateTime(update.createdAt, options),
    ),
    createElementTree("p", null, update.text),
  );

/**
 * Announcements, newest first.
 * @param {{text: string, createdAt: string}[]} [updates] - the host's announcements
 * @param {DetailOptions} [options] - the pane's options and callbacks
 * @returns {HTMLElement} - the announcements section
 */
function renderUpdates(updates = [], options = {}) {
  const newestFirst = [...updates].sort(
    (firstUpdate, secondUpdate) =>
      Date.parse(secondUpdate.createdAt) - Date.parse(firstUpdate.createdAt),
  );
  return createElementTree(
    "section",
    { class: "detail__section", "aria-labelledby": UPDATES_HEADING_ID },
    createElementTree("h3", { id: UPDATES_HEADING_ID }, "Updates"),
    newestFirst.length
      ? createElementTree(
          "ol",
          { class: "updates" },
          newestFirst.map((update) => renderUpdate(update, options)),
        )
      : createElementTree("p", { class: "muted" }, "No announcements yet."),
  );
}

/**
 * The link to the event's own web page, when it is a safe http(s) URL.
 * @param {unknown} sourceUrl - the record's source URL (untrusted)
 * @returns {HTMLElement|null} - the link paragraph, or null
 */
function renderSourceLink(sourceUrl) {
  const safeSourceUrl = safeHttpUrl(sourceUrl);
  if (!safeSourceUrl) return null;
  return createElementTree(
    "p",
    null,
    createElementTree(
      "a",
      { href: safeSourceUrl, ...NEW_TAB_LINK_ATTRIBUTES },
      "Event page",
    ),
  );
}

/**
 * The article's data-* attributes: the event's URI (left off when unknown) and, once the
 * record check has run, whether the record matched the lexicon.
 * @param {string|null|undefined} eventUri - the event's AT URI
 * @param {unknown} lexiconIssues - the record check's result, when it has run
 * @returns {Record<string, string>} - the dataset
 */
const articleDataset = (eventUri, lexiconIssues) => ({
  ...(eventUri ? { uri: eventUri } : {}),
  ...(Array.isArray(lexiconIssues)
    ? { lexiconValid: String(lexiconIssues.length === 0) }
    : {}),
});

/**
 * Render the full detail article for an event. The `.detail__map` container is filled in
 * by the detail view (the map needs Leaflet). Display fields come from the sanitized
 * display event; the action buttons receive the original EventView, so Edit / Delete
 * hand the host's real record to the compose modal.
 * @param {object} event - the EventView, with its `updates`
 * @param {DetailOptions} [options] - the pane's options and callbacks
 * @returns {HTMLElement} - the article
 */
export function renderDetail(event, options = {}) {
  const displayEvent = toDisplayEvent(event);
  const ended = isEnded(displayEvent, options.now);
  return createElementTree(
    "article",
    {
      class: "detail",
      "aria-labelledby": DETAIL_TITLE_ID,
      dataset: articleDataset(displayEvent.uri, options.lexiconIssues),
    },
    renderToolbar(options, displayEvent.uri),
    renderHeader(displayEvent, options),
    renderFacts(displayEvent, options),
    renderTags(displayEvent.tags),
    createElementTree(
      "div",
      { class: DETAIL_ACTIONS_CLASS },
      renderActions(event, { ...options, ended }),
    ),
    options.onToggleSubscribe && !ended && renderPrivacyNote(),
    createElementTree("div", {
      class: DETAIL_MAP_CLASS,
      "aria-label": "Event location map",
    }),
    displayEvent.description &&
      createElementTree(
        "p",
        { class: "detail__description" },
        displayEvent.description,
      ),
    renderSourceLink(displayEvent.sourceUrl),
    renderUpdates(displayEvent.updates, options),
  );
}

/**
 * Add the record check's result to an article drawn without it: record it on the
 * article (data-lexicon-valid) and, when the record breaks the lexicon, show the notice
 * under the title (before "Updated ..."), as renderDetail would have.
 * @param {HTMLElement} article - from renderDetail
 * @param {import('../../lexicon/validateEvent.js').ValidationIssue[]} issues - the
 *   problems found (empty when the record is valid)
 * @returns {void}
 */
export function applyLexiconIssues(article, issues) {
  if (!article || !Array.isArray(issues)) return;
  article.dataset.lexiconValid = String(issues.length === 0);
  const header = article.querySelector(".detail__header");
  if (!issues.length || !header || header.querySelector(".detail__invalid"))
    return;
  const notice = renderInvalidRecordNotice();
  const updatedLine = header.querySelector(".detail__updated");
  if (updatedLine) updatedLine.before(notice);
  else header.append(notice);
}
