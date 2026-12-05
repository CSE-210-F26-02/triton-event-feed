/**
 * Stand-in for a group's page (views/group/groupPageView.js, #17), which is loaded the
 * first time a group is opened, so the page's code stays out of the page's first
 * download (see deferredView.js and views/detail/deferredDetailView.js).
 *
 * Until it is loaded, closing the page or redrawing it does not load it, and a group
 * opened while it loads is shown once it is there (unless the page was closed or
 * another group opened meanwhile). The groups this browser just created are kept here,
 * so they can be shown (and offered in the compose form's group choice) before the page
 * is loaded and before the AppView indexed them.
 * @module views/group/deferredGroupPageView
 */
import { createLazyLoader } from "../../util.js";

/**
 * @typedef {object} GroupPageView
 * @property {(uri: string|null) => Promise<void>} open - shows a group
 * @property {() => void} close - clears the pane
 * @property {() => void} refresh - redraws the open group
 * @property {string|null} currentUri - the group shown, or null
 */

/**
 * @typedef {object} DeferredGroupPane
 * @property {HTMLElement} root - the pane the group is drawn in
 * @property {() => Promise<GroupPageView>} loadViewOnce - loads and creates the real
 *   view (once; a failed load is tried again next time)
 * @property {(error: unknown) => void} onLoadFailed - tells the user the load failed
 * @property {Map<string, object>} createdGroups - just-created groups, by URI
 * @property {GroupPageView|null} loadedView - the real view, once loaded
 * @property {string|null} pendingUri - the group to show once the view is loaded
 * @property {number} openCount - counts opens and closes, so a load that finishes
 *   after another open or a close does not show an outdated group
 */

/**
 * A GroupView for a group this browser just saved, before the AppView has indexed it.
 * @param {{uri: string, cid?: string, record: object}} created - what the group form
 *   wrote
 * @param {{did: string, handle?: string|null}} writer - the account that wrote it
 * @returns {object} - the GroupView (with no events yet)
 */
export const createdGroupView = ({ uri, cid, record }, writer) => ({
  uri,
  cid: cid ?? null,
  authorDid: writer.did,
  authorHandle: writer.handle ?? null,
  name: record.name,
  description: record.description ?? "",
  createdAt: record.createdAt,
  eventCount: 0,
});

/**
 * A user's groups as the AppView lists them, plus the ones this browser just created
 * that it has not indexed yet (Jetstream delivers a new record about a second later),
 * so a host can add an event to a group right after creating it.
 * @param {unknown} indexedGroups - GroupViews from GET /api/groups/records (untrusted)
 * @param {object[]} createdGroups - the user's just-created GroupViews
 * @returns {object[]} - every group once, the indexed copy first
 */
export function addCreatedGroups(indexedGroups, createdGroups) {
  const listedGroups = Array.isArray(indexedGroups) ? indexedGroups : [];
  const listedUris = new Set(listedGroups.map((group) => group?.uri));
  return [
    ...listedGroups,
    ...createdGroups.filter((group) => !listedUris.has(group.uri)),
  ];
}

/**
 * Open a group: at once when the real view is loaded; otherwise load it first, then
 * open the group unless the page was closed or another group opened meanwhile.
 * @param {DeferredGroupPane} pane - the stand-in's state
 * @param {string|null} uri - the group's AT URI (null for a malformed link)
 * @returns {Promise<void>} - resolves once the group is shown (or the load failed)
 */
async function openWhenLoaded(pane, uri) {
  const thisOpen = ++pane.openCount;
  pane.pendingUri = uri;
  try {
    pane.loadedView ??= await pane.loadViewOnce();
  } catch (error) {
    if (thisOpen === pane.openCount) pane.onLoadFailed(error);
    return;
  }
  if (thisOpen !== pane.openCount) return;
  pane.pendingUri = null;
  return pane.loadedView.open(uri);
}

/**
 * Close the page: the real one when loaded, and forget a group waiting for the load.
 * @param {DeferredGroupPane} pane - the stand-in's state
 * @returns {void}
 */
function closePane(pane) {
  pane.openCount++;
  pane.pendingUri = null;
  if (pane.loadedView) pane.loadedView.close();
  else pane.root.replaceChildren();
}

/**
 * Create the stand-in for a group's page.
 * @param {{root: HTMLElement,
 *   loadGroupPageView: (createdGroups: Map<string, object>) => Promise<GroupPageView>,
 *   onLoadFailed: (error: unknown) => void}} options - the pane element; how to import
 *   and create the real view (given the just-created groups); how to tell the user the
 *   view could not be loaded
 * @returns {GroupPageView & {rememberCreatedGroup(groupView: object): void,
 *   createdGroupsBy(authorDid: string): object[]}} - the same methods as the real
 *   view, plus rememberCreatedGroup, which keeps a just-created group to show until
 *   the AppView has indexed it, and createdGroupsBy, which lists one account's
 * @throws {TypeError} when an option has the wrong type
 */
export function createDeferredGroupPageView({
  root,
  loadGroupPageView,
  onLoadFailed,
}) {
  if (typeof root?.replaceChildren !== "function")
    throw new TypeError("createDeferredGroupPageView needs the pane element");
  if (
    typeof loadGroupPageView !== "function" ||
    typeof onLoadFailed !== "function"
  )
    throw new TypeError(
      "createDeferredGroupPageView needs loadGroupPageView and onLoadFailed functions",
    );
  const createdGroups = new Map();
  /** @type {DeferredGroupPane} */
  const pane = {
    root,
    loadViewOnce: createLazyLoader(() => loadGroupPageView(createdGroups)),
    onLoadFailed,
    createdGroups,
    loadedView: null,
    pendingUri: null,
    openCount: 0,
  };
  return {
    open: (uri) => openWhenLoaded(pane, uri),
    close: () => closePane(pane),
    refresh: () => pane.loadedView?.refresh(),
    rememberCreatedGroup: (groupView) =>
      pane.createdGroups.set(groupView.uri, groupView),
    createdGroupsBy: (authorDid) =>
      [...pane.createdGroups.values()].filter(
        (group) => group.authorDid === authorDid,
      ),
    get currentUri() {
      return pane.pendingUri ?? pane.loadedView?.currentUri ?? null;
    },
  };
}
