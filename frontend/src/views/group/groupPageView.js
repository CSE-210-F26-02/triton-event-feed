/**
 * A group's page (#17): the group's name, description and creator, and its upcoming
 * events, shown in the same pane as the event detail (it replaces the map while open).
 * Its address is `#/group/<creator DID>/<record key>` (router.js), so it can be shared.
 *
 * A group is a named collection of events, such as a campus club. The group comes from
 * GET /api/group and its events from GET /api/events?group=, both answered by the
 * AppView (backend/api/groups.py, backend/api/events.py). Ended events are left out
 * (the page lists upcoming events), like the backend does by default.
 * @module views/group/groupPageView
 */
import { createElementTree } from "../../dom.js";
import { isEnded } from "../../events/eventStatus.js";
import { isPlainObject } from "../../lexicon/eventView.js";
import { renderCard } from "../list/eventCard.js";

/** Prefix for card ids on this page (the feed uses the default prefix). */
const CARD_ID_PREFIX = "group-event";
/** Id of the page title, which gets focus when the page opens. */
const GROUP_TITLE_ID = "group-title";
/** GET /api/group statuses that mean the group does not exist (or is not indexed). */
const GONE_STATUSES = new Set([400, 404, 422]);

/** The page's fixed texts. */
export const GROUP_PAGE_TEXT = Object.freeze({
  back: "← All events",
  loading: "Loading group…",
  missing: "Group not found.",
  failed: "Could not load this group.",
  loadingEvents: "Loading events…",
  eventsFailed: "Could not load this group's events.",
  noEvents: "No upcoming events in this group yet.",
});

/** What is known about the group, or why it is not shown. */
export const GROUP_STATUS = Object.freeze({
  loading: "loading",
  loaded: "loaded",
  missing: "missing",
  failed: "failed",
});

/**
 * @typedef {object} GroupPageDependencies
 * @property {{getGroup(uri: string): Promise<{data: any}>,
 *   listEvents(params: object): Promise<{data: any}>}} api - the AppView client
 * @property {() => Set<string>} getSubscribed - the subscribed event URIs
 * @property {() => void} onClose - leaves the page ("← All events")
 * @property {(uri: string) => void} onOpen - opens an event's detail page
 * @property {(tag: string) => void} onTagClick - leaves the page, filtering by the tag
 * @property {(event: object) => void} onToggleSubscribe - subscribes or unsubscribes
 * @property {() => Date} [now] - the current time
 * @property {Map<string, object>} [createdGroups] - groups this browser just created,
 *   by URI, shown until the AppView has indexed them (kept by
 *   deferredGroupPageView.js, which outlives the page's first load)
 */

/**
 * @typedef {object} GroupPageContent
 * @property {string} status - one of GROUP_STATUS
 * @property {object|null} group - the GroupView, once loaded
 * @property {object[]|null} events - the group's events, null while they load
 * @property {boolean} eventsFailed - true when the events could not be loaded
 */

/**
 * The line naming who created the group: their handle, else their DID.
 * @param {object} group - the GroupView
 * @returns {string} - e.g. "Created by @acm.ucsd.edu"
 */
export const createdByText = (group) =>
  typeof group.authorHandle === "string" && group.authorHandle
    ? `Created by @${group.authorHandle}`
    : `Created by ${group.authorDid}`;

/**
 * The page title: the group's name, or what is happening instead.
 * @param {GroupPageContent} content - what is known about the group
 * @returns {string} - the title text
 */
function titleText({ status, group }) {
  if (status === GROUP_STATUS.loaded) return group.name;
  if (status === GROUP_STATUS.missing) return GROUP_PAGE_TEXT.missing;
  if (status === GROUP_STATUS.failed) return GROUP_PAGE_TEXT.failed;
  return GROUP_PAGE_TEXT.loading;
}

/**
 * The group's header: its name, description and creator.
 * @param {GroupPageContent} content - what is known about the group
 * @returns {HTMLElement} - the header
 */
function renderGroupHeader(content) {
  const { status, group } = content;
  const loaded = status === GROUP_STATUS.loaded;
  return createElementTree(
    "header",
    { class: "detail__header group-header" },
    createElementTree(
      "h2",
      { id: GROUP_TITLE_ID, class: "detail__title", tabindex: "-1" },
      titleText(content),
    ),
    loaded &&
      group.description &&
      createElementTree(
        "p",
        { class: "group-header__description" },
        group.description,
      ),
    loaded &&
      createElementTree(
        "p",
        { class: "group-header__creator muted" },
        createdByText(group),
      ),
  );
}

/**
 * The group's upcoming events as cards, or the loading, error or empty text.
 * @param {GroupPageContent} content - the group's events
 * @param {GroupPageDependencies} dependencies - the cards' callbacks
 * @param {Date} now - the current time, to drop ended events
 * @returns {HTMLElement|null} - the list, or null when the group is not shown
 */
function renderGroupEvents(
  { status, events, eventsFailed },
  dependencies,
  now,
) {
  if (status !== GROUP_STATUS.loaded) return null;
  if (eventsFailed)
    return createElementTree(
      "p",
      { class: "error" },
      GROUP_PAGE_TEXT.eventsFailed,
    );
  if (!events)
    return createElementTree(
      "p",
      { class: "loading", role: "status" },
      GROUP_PAGE_TEXT.loadingEvents,
    );
  const upcoming = events.filter((event) => !isEnded(event, now));
  if (!upcoming.length)
    return createElementTree("p", { class: "empty" }, GROUP_PAGE_TEXT.noEvents);
  const cardOptions = {
    now,
    idPrefix: CARD_ID_PREFIX,
    subscribed: dependencies.getSubscribed(),
    onOpen: dependencies.onOpen,
    onTagClick: dependencies.onTagClick,
    onToggleSubscribe: dependencies.onToggleSubscribe,
  };
  return createElementTree(
    "div",
    { class: "grid group-page__list" },
    upcoming.map((event) => renderCard(event, cardOptions)),
  );
}

/**
 * Render the whole page.
 * @param {GroupPageContent} content - what is known about the group and its events
 * @param {GroupPageDependencies} dependencies - the page's callbacks
 * @param {Date} now - the current time
 * @returns {HTMLElement} - the page
 */
export function renderGroupPage(content, dependencies, now) {
  return createElementTree(
    "article",
    { class: "detail group-page", "aria-labelledby": GROUP_TITLE_ID },
    createElementTree(
      "div",
      { class: "detail__toolbar" },
      createElementTree(
        "button",
        {
          type: "button",
          class: "button",
          onclick: () => dependencies.onClose(),
        },
        GROUP_PAGE_TEXT.back,
      ),
    ),
    renderGroupHeader(content),
    renderGroupEvents(content, dependencies, now),
  );
}

/**
 * Load the group from GET /api/group.
 * @param {GroupPageDependencies["api"]} api - the AppView client
 * @param {string|null} groupUri - the group record's AT URI (null: a malformed route)
 * @returns {Promise<{status: string, group: object|null}>} - the group, or why not
 */
export async function loadGroup(api, groupUri) {
  if (!groupUri) return { status: GROUP_STATUS.missing, group: null };
  try {
    const { data: group } = await api.getGroup(groupUri);
    return isPlainObject(group) && typeof group.name === "string"
      ? { status: GROUP_STATUS.loaded, group }
      : { status: GROUP_STATUS.missing, group: null };
  } catch (error) {
    const status = GONE_STATUSES.has(error?.status)
      ? GROUP_STATUS.missing
      : GROUP_STATUS.failed;
    return { status, group: null };
  }
}

/**
 * Load the group's events from GET /api/events?group=.
 * @param {GroupPageDependencies["api"]} api - the AppView client
 * @param {string} groupUri - the group record's AT URI
 * @returns {Promise<{events: object[]|null, eventsFailed: boolean}>} - the events, or
 *   eventsFailed when they could not be loaded
 */
export async function loadGroupEvents(api, groupUri) {
  try {
    const { data } = await api.listEvents({ group: groupUri });
    const events = Array.isArray(data?.events) ? data.events : [];
    return { events: events.filter(isPlainObject), eventsFailed: false };
  } catch {
    return { events: null, eventsFailed: true };
  }
}

/**
 * @typedef {object} GroupPage
 * @property {HTMLElement} root - the element the page is drawn in
 * @property {GroupPageDependencies} dependencies - with now set
 * @property {string|null} uri - the open group's AT URI
 * @property {GroupPageContent} content - what is known about it
 * @property {boolean} isOpen - whether the page is shown
 * @property {number} generation - bumped on open/close so stale loads are discarded
 * @property {Map<string, object>} createdGroups - groups this browser just created,
 *   by URI, shown until the AppView has indexed them
 */

/** What the page knows about a group before anything has loaded. */
const LOADING_CONTENT = Object.freeze({
  status: GROUP_STATUS.loading,
  group: null,
  events: null,
  eventsFailed: false,
});

/**
 * Draw the page from what is known, keeping focus on the title if it had it.
 * @param {GroupPage} page - the page controller's state
 * @returns {void}
 */
function paintGroupPage({ root, dependencies, content, isOpen }) {
  if (!isOpen) return;
  const hadFocus = document.activeElement?.id === GROUP_TITLE_ID;
  const pageElement = renderGroupPage(
    content,
    dependencies,
    dependencies.now(),
  );
  root.replaceChildren(pageElement);
  if (hadFocus) pageElement.querySelector(`#${GROUP_TITLE_ID}`)?.focus();
}

/**
 * Merge newly loaded content and redraw, unless the page was closed or reopened since
 * the load started.
 * @param {GroupPage} page - the page controller's state
 * @param {number} startedGeneration - the generation the load started in
 * @param {Partial<GroupPageContent>} loadedContent - what was loaded
 * @returns {boolean} - true when the content was still wanted and is now shown
 */
function showLoaded(page, startedGeneration, loadedContent) {
  if (startedGeneration !== page.generation || !page.isOpen) return false;
  page.content = { ...page.content, ...loadedContent };
  paintGroupPage(page);
  return true;
}

/**
 * Show the page for one group: draw it as loading and focus its title, then load the
 * group, then its events.
 * @param {GroupPage} page - the page controller's state
 * @param {string|null} groupUri - the group record's AT URI (null: a malformed route)
 * @returns {Promise<void>} - resolves once everything that could load is shown
 */
async function openGroupPage(page, groupUri) {
  page.isOpen = true;
  page.generation++;
  page.uri = groupUri;
  page.content = { ...LOADING_CONTENT };
  const startedGeneration = page.generation;
  paintGroupPage(page);
  page.root.querySelector(`#${GROUP_TITLE_ID}`)?.focus();
  const { api } = page.dependencies;
  const loadedGroup = withCreatedGroup(
    await loadGroup(api, groupUri),
    page.createdGroups,
    groupUri,
  );
  if (!showLoaded(page, startedGeneration, loadedGroup)) return;
  if (loadedGroup.status !== GROUP_STATUS.loaded) return;
  showLoaded(page, startedGeneration, await loadGroupEvents(api, groupUri));
}

/**
 * The loaded group, or the copy of a group this browser just created when the AppView
 * has not indexed it yet (Jetstream delivers a new record about a second later). Once
 * the AppView has it, the copy is forgotten.
 * @param {{status: string, group: object|null}} loadedGroup - from loadGroup
 * @param {Map<string, object>} createdGroups - the just-created groups, by URI
 * @param {string|null} groupUri - the group record's AT URI
 * @returns {{status: string, group: object|null}} - what to show
 */
export function withCreatedGroup(loadedGroup, createdGroups, groupUri) {
  if (loadedGroup.status === GROUP_STATUS.loaded) {
    createdGroups.delete(groupUri);
    return loadedGroup;
  }
  const createdGroup = createdGroups.get(groupUri);
  if (loadedGroup.status !== GROUP_STATUS.missing || !createdGroup)
    return loadedGroup;
  return { status: GROUP_STATUS.loaded, group: createdGroup };
}

/**
 * Clear the pane and forget the group.
 * @param {GroupPage} page - the page controller's state
 * @returns {void}
 */
function closeGroupPage(page) {
  page.isOpen = false;
  page.generation++;
  page.uri = null;
  page.content = { ...LOADING_CONTENT };
  page.root.replaceChildren();
}

/**
 * Create the group page controller.
 * @param {HTMLElement} root - the element the page is drawn in
 * @param {GroupPageDependencies} dependencies - the page's services and callbacks
 * @returns {{open(uri: string|null): Promise<void>, refresh(): void, close(): void,
 *   readonly isOpen: boolean, readonly currentUri: string|null}} - the controller:
 *   refresh redraws (e.g. after a subscription changed)
 */
export function createGroupPageView(root, dependencies) {
  /** @type {GroupPage} */
  const page = {
    root,
    dependencies: {
      ...dependencies,
      now: dependencies.now ?? (() => new Date()),
    },
    uri: null,
    content: { ...LOADING_CONTENT },
    isOpen: false,
    generation: 0,
    createdGroups: dependencies.createdGroups ?? new Map(),
  };
  return {
    open: (groupUri) => openGroupPage(page, groupUri),
    refresh: () => paintGroupPage(page),
    close: () => closeGroupPage(page),
    get isOpen() {
      return page.isOpen;
    },
    get currentUri() {
      return page.isOpen ? page.uri : null;
    },
  };
}
