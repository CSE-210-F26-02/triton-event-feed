/**
 * Event detail pane: replaces the big map while an event is open (#14). It shows the
 * article from views/detail/detailArticle.js plus a small pin map, and keeps focus where
 * the user expects it.
 *
 * What to show comes from views/detail/eventDetailLoader.js (fetching, stale answers);
 * the record check from views/detail/eventRecordCheck.js. This module only mounts the
 * result, manages the pin map's lifecycle and moves focus.
 * @module views/detail/detailView
 */
import { isEnded } from "../../events/eventStatus.js";
import { toDisplayEvent } from "../../lexicon/eventView.js";
import { runInBackground } from "../../util.js";
import { createPinMap } from "../map/pinMap.js";
import { renderActions } from "./detailActions.js";
import {
  DETAIL_ACTIONS_CLASS,
  DETAIL_MAP_CLASS,
  applyLexiconIssues,
  renderDetail,
} from "./detailArticle.js";
import {
  DETAIL_OUTCOMES,
  createEventDetailLoader,
} from "./eventDetailLoader.js";
import {
  DETAIL_TITLE_ID,
  renderLoadError,
  renderLoadingNotice,
  renderNotFound,
} from "./detailPages.js";
import {
  checkEventRecord,
  findEventIssuesOnDemand,
  warnInvalidRecord,
} from "./eventRecordCheck.js";

/**
 * @typedef {{api: {getEvent(uri: string): Promise<{data: object, stale: boolean}>},
 *   findEvent?: (uri: string) => object|null, canEdit?: (event: object) => boolean,
 *   isSubscribed?: (uri: string) => boolean, onToggleSubscribe?: (event: object) => void,
 *   onEdit?: (event: object) => void, onDelete?: (event: object) => void, onClose?: () => void,
 *   onCopyLink?: (uri: string) => void, onOpenGroup?: (groupUri: string) => void,
 *   onCopyCoordinates?: (coordinatesText: string) => void,
 *   onDownloadIcs?: (event: object, pageUrl: string|null) => void,
 *   pageUrlFor?: (eventUri: string) => string|null,
 *   mapConfig?: import('../../config.js').MapConfig,
 *   pinMapFactory?: (root: HTMLElement) => ReturnType<typeof createPinMap>,
 *   now?: () => Date, onInvalidRecord?: (uri: string,
 *   issues: import('../../lexicon/validateEvent.js').ValidationIssue[]) => void,
 *   findEventIssues?: (event: object) =>
 *   Promise<import('../../lexicon/validateEvent.js').ValidationIssue[]>}} DetailDependencies
 *   `findEventIssues` checks a record against the lexicon (default: loads the check on
 *   first use, findEventIssuesOnDemand).
 */

/**
 * @typedef {object} DetailPane
 * @property {HTMLElement} root - the pane the event is drawn in
 * @property {DetailDependencies} dependencies - with every default filled in
 * @property {ReturnType<typeof createEventDetailLoader>} loader - loads the event
 * @property {{uri: string, event: object|null, stale: boolean}|null} displayed - what
 *   the pane shows (event is null while it loads)
 * @property {{show(event: object): Promise<void>, destroy(): void}|null} pinMap - the
 *   pin map on screen, if any
 */

/**
 * Fill in the defaults of the detail view's dependencies.
 * @param {DetailDependencies} dependencies - as given by the app (or a test)
 * @returns {DetailDependencies} - the same, with every optional service set
 */
const withDefaultDependencies = (dependencies) => ({
  ...dependencies,
  findEvent: dependencies.findEvent ?? (() => null),
  pinMapFactory:
    dependencies.pinMapFactory ??
    ((container) =>
      createPinMap(container, { config: dependencies.mapConfig })),
  now: dependencies.now ?? (() => new Date()),
  onInvalidRecord: dependencies.onInvalidRecord ?? warnInvalidRecord,
  findEventIssues: dependencies.findEventIssues ?? findEventIssuesOnDemand,
});

/**
 * Per-render action options derived from the latest app state.
 * @param {DetailDependencies} dependencies - the view's services and callbacks
 * @param {object} event - the EventView shown
 * @returns {import('./detailActions.js').ActionOptions} - its edit rights, subscription
 *   state and callbacks
 */
const actionOptionsFor = (dependencies, event) => ({
  canEdit: Boolean(dependencies.canEdit?.(event)),
  subscribed: Boolean(dependencies.isSubscribed?.(event.uri)),
  ended: isEnded(event, dependencies.now()),
  onToggleSubscribe: dependencies.onToggleSubscribe,
  onEdit: dependencies.onEdit,
  onDelete: dependencies.onDelete,
  onCopyCoordinates: dependencies.onCopyCoordinates,
  onDownloadIcs: dependencies.onDownloadIcs,
  pageUrlFor: dependencies.pageUrlFor,
});

/**
 * Release the pin map on screen, if any (call before its container goes away).
 * @param {DetailPane} pane - the detail pane
 * @returns {void}
 */
function releasePinMap(pane) {
  pane.pinMap?.destroy();
  pane.pinMap = null;
}

/**
 * Whether keyboard focus is inside the pane.
 * @param {DetailPane} pane - the detail pane
 * @returns {boolean} - true when the focused element is in the pane
 */
const paneHasFocus = (pane) => pane.root.contains(document.activeElement);

/**
 * Swap the pane content, releasing the old pin map; optionally focus the title.
 * @param {DetailPane} pane - the detail pane
 * @param {HTMLElement} content - the new content
 * @param {{focus?: boolean}} [mountOptions] - focus: move focus to the title (default)
 * @returns {void} - nothing; the pane is replaced in place
 */
function mountContent(pane, content, { focus = true } = {}) {
  releasePinMap(pane);
  pane.root.replaceChildren(content);
  if (focus) content.querySelector(`#${DETAIL_TITLE_ID}`)?.focus();
}

/**
 * Start the pin map in the article's map box. A map that cannot load shows its own
 * notice, so its failure is not reported again here.
 * @param {DetailPane} pane - the detail pane
 * @param {HTMLElement} article - the article just mounted
 * @param {object} event - the EventView it shows
 * @returns {void}
 */
function startPinMap(pane, article, event) {
  pane.pinMap = pane.dependencies.pinMapFactory(
    article.querySelector(`.${DETAIL_MAP_CLASS}`),
  );
  pane.pinMap.show(toDisplayEvent(event)).catch(() => {
    /* createPinMap renders its own error notice */
  });
}

/**
 * Check a shown event against the lexicon, then mark the article if it is still on
 * screen. The event stays rendered whatever the outcome.
 * @param {DetailPane} pane - the detail pane
 * @param {object} event - the EventView shown
 * @param {HTMLElement} article - its article in the pane
 * @returns {Promise<void>} - resolves once the check is done
 */
async function checkShownRecord(pane, event, article) {
  const issues = await checkEventRecord(event, pane.dependencies);
  if (issues && pane.root.contains(article))
    applyLexiconIssues(article, issues);
}

/**
 * Render an event (and its pin map), then check its record.
 * @param {DetailPane} pane - the detail pane
 * @param {{event: object, stale: boolean, focus: boolean}} shown - the EventView, true
 *   when it is a saved copy, and whether to move focus to its title
 * @returns {Promise<void>} - resolves once the record check is done
 */
function showEvent(pane, { event, stale, focus }) {
  const { dependencies } = pane;
  pane.displayed = { uri: event.uri, event, stale };
  const article = renderDetail(event, {
    stale,
    now: dependencies.now(),
    onClose: dependencies.onClose,
    onCopyLink: dependencies.onCopyLink,
    onOpenGroup: dependencies.onOpenGroup,
    ...actionOptionsFor(dependencies, event),
  });
  mountContent(pane, article, { focus });
  startPinMap(pane, article, event);
  return checkShownRecord(pane, event, article);
}

/**
 * Show "Event not found".
 * @param {DetailPane} pane - the detail pane
 * @returns {void}
 */
function showMissing(pane) {
  pane.displayed = null;
  mountContent(pane, renderNotFound({ onClose: pane.dependencies.onClose }));
}

/**
 * Show what a finished load decided: the event, "Event not found" or the error page.
 * Focus moves to the title unless the feed copy was already shown and the user has
 * since moved focus out of the pane.
 * @param {DetailPane} pane - the detail pane
 * @param {import('./eventDetailLoader.js').DetailOutcome} outcome - from the loader
 * @param {string} uri - the AT URI that was opened (for Try again)
 * @returns {Promise<void>|void} - the record check of a shown event, if one started
 */
function showOutcome(pane, outcome, uri) {
  if (outcome.kind === DETAIL_OUTCOMES.superseded) return;
  if (outcome.kind === DETAIL_OUTCOMES.missing) return showMissing(pane);
  if (outcome.kind === DETAIL_OUTCOMES.event)
    return showEvent(pane, {
      event: outcome.event,
      stale: outcome.stale,
      focus: !outcome.feedCopyShown || paneHasFocus(pane),
    });
  mountContent(
    pane,
    renderLoadError({
      onClose: pane.dependencies.onClose,
      onRetry: () => openEvent(pane, uri),
    }),
  );
}

/**
 * Open an event by AT URI: the feed copy (or "Loading event…") at once, then what the
 * loader decides. `null` (a malformed link) or a URI that is not an
 * app.communitymap.event record shows "Event not found" without a request.
 * @param {DetailPane} pane - the detail pane
 * @param {string|null} uri - the event's AT URI, or null for a malformed link
 * @returns {Promise<void>} - resolves once the event (or a notice) is shown
 */
async function openEvent(pane, uri) {
  const load = pane.loader.start(uri);
  if (!load.isEventUri) return showMissing(pane);
  pane.displayed = { uri, event: null, stale: false };
  if (load.feedCopy)
    runInBackground(
      showEvent(pane, { event: load.feedCopy, stale: false, focus: true }),
      "Checking the event record",
    );
  else mountContent(pane, renderLoadingNotice());
  await showOutcome(pane, await load.outcome, uri);
}

/** An action menu's button while its list is open (Get directions, Add to calendar). */
const OPEN_MENU_SELECTOR = '[aria-expanded="true"][data-slot]';

/**
 * Re-render only the action buttons (subscription / edit rights changed), keeping
 * focus on the action that had it and an open menu open. (Every list refresh calls
 * this, so a menu the user just opened would otherwise close under them.)
 * @param {DetailPane} pane - the detail pane
 * @returns {void}
 */
function refreshActions(pane) {
  const slot = pane.root.querySelector(`.${DETAIL_ACTIONS_CLASS}`);
  const shownEvent = pane.displayed?.event;
  if (!slot || !shownEvent) return;
  const focusedAction = document.activeElement?.dataset?.action;
  const openMenus = [...slot.querySelectorAll(OPEN_MENU_SELECTOR)].map(
    (trigger) => trigger.dataset.slot,
  );
  slot.replaceChildren(
    ...renderActions(
      shownEvent,
      actionOptionsFor(pane.dependencies, shownEvent),
    ),
  );
  for (const menuSlot of openMenus)
    slot.querySelector(`button[data-slot="${menuSlot}"]`)?.click();
  if (focusedAction)
    slot.querySelector(`[data-action="${focusedAction}"]`)?.focus();
}

/**
 * Clear the pane and cancel any in-flight load.
 * @param {DetailPane} pane - the detail pane
 * @returns {void}
 */
function closePane(pane) {
  pane.loader.cancel();
  pane.displayed = null;
  releasePinMap(pane);
  pane.root.replaceChildren();
}

/**
 * Create the detail pane controller. An event opened from the feed is shown at once and
 * refreshed from GET /api/event; if that fails it stays shown from the feed copy (marked
 * "Saved copy"), while a deep link with no feed copy shows "Could not load". Records
 * that break the lexicon get a notice, are reported to `onInvalidRecord` (default:
 * console.warn), and stay rendered best-effort.
 * @param {HTMLElement} root - the pane the event is drawn in
 * @param {DetailDependencies} dependencies - the view's services and callbacks
 * @returns {{open(uri: string|null): Promise<void>, close(): void, refreshActions(): void,
 *   readonly currentUri: string|null, readonly currentEvent: object|null}} - the view
 */
export function createDetailView(root, dependencies) {
  const completeDependencies = withDefaultDependencies(dependencies);
  /** @type {DetailPane} */
  const pane = {
    root,
    dependencies: completeDependencies,
    loader: createEventDetailLoader(completeDependencies),
    displayed: null,
    pinMap: null,
  };
  return {
    open: (uri) => openEvent(pane, uri),
    close: () => closePane(pane),
    refreshActions: () => refreshActions(pane),
    get currentUri() {
      return pane.displayed?.uri ?? null;
    },
    get currentEvent() {
      return pane.displayed?.event ?? null;
    },
  };
}
