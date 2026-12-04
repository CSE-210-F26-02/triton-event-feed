/**
 * Stand-in for the event detail pane (views/detail/detailView.js), which is loaded the
 * first time an event is opened, so the pane and everything only it uses (the article,
 * its action buttons, the pin map, calendar export) stay out of the page's first
 * download. The app warms it once startup is done (preload), so opening an event from
 * the list usually finds it loaded.
 *
 * Until it is loaded, opening an event shows the pane's own "Loading event…" notice
 * (focused, as a deep link to an event not in the list does), and closing the pane or
 * redrawing its buttons does not load it. A load that fails (offline before the file
 * was cached) shows the pane's "Could not load this event" page with Try again.
 * @module views/detail/deferredDetailView
 */
import { createLazyLoader } from "../../util.js";
import {
  DETAIL_TITLE_ID,
  renderLoadError,
  renderLoadingNotice,
} from "./detailPages.js";

/**
 * @typedef {object} DetailView
 * @property {(uri: string|null) => Promise<void>} open - shows an event
 * @property {() => void} close - clears the pane
 * @property {() => void} refreshActions - redraws the open event's buttons
 * @property {string|null} currentUri - the AT URI the pane shows, or null
 */

/**
 * @typedef {object} DeferredDetailPane
 * @property {HTMLElement} root - the pane the event is drawn in
 * @property {() => Promise<DetailView>} loadViewOnce - loads and creates the real view
 *   (once; a failed load is tried again next time)
 * @property {() => void} onClose - leaves the pane (its error page's Back button)
 * @property {(error: unknown) => void} onLoadFailed - tells the user the load failed
 * @property {DetailView|null} loadedView - the real view, once loaded
 * @property {string|null} pendingUri - the event to show once the view is loaded
 * @property {number} openCount - counts opens and closes, so a load that finishes
 *   after another open or a close does not show an outdated event
 */

/**
 * Check the options of createDeferredDetailView.
 * @param {{root: unknown, loadDetailView: unknown, onClose: unknown,
 *   onLoadFailed: unknown}} options - the options as passed in
 * @returns {void}
 * @throws {TypeError} when an option has the wrong type
 */
function checkDeferredDetailOptions({
  root,
  loadDetailView,
  onClose,
  onLoadFailed,
}) {
  if (typeof root?.replaceChildren !== "function")
    throw new TypeError("createDeferredDetailView needs the pane element");
  for (const [name, value] of Object.entries({
    loadDetailView,
    onClose,
    onLoadFailed,
  }))
    if (typeof value !== "function")
      throw new TypeError(`createDeferredDetailView needs an ${name} function`);
}

/**
 * Replace the pane's content and move focus to its title.
 * @param {HTMLElement} root - the pane
 * @param {HTMLElement} content - the new content
 * @returns {void}
 */
function showFocusedContent(root, content) {
  root.replaceChildren(content);
  root.querySelector(`#${DETAIL_TITLE_ID}`)?.focus();
}

/**
 * Load the real view, remembering it once it is there.
 * @param {DeferredDetailPane} pane - the stand-in's state
 * @returns {Promise<DetailView>} - the real view
 */
async function loadView(pane) {
  pane.loadedView ??= await pane.loadViewOnce();
  return pane.loadedView;
}

/**
 * Open an event: at once when the real view is loaded; otherwise show the loading
 * notice, load the view, then open the event unless the pane was closed or another
 * event opened meanwhile.
 * @param {DeferredDetailPane} pane - the stand-in's state
 * @param {string|null} uri - the event's AT URI (null for a malformed link)
 * @returns {Promise<void>} - resolves once the event (or a notice) is shown
 */
async function openWhenLoaded(pane, uri) {
  const thisOpen = ++pane.openCount;
  if (pane.loadedView) {
    pane.pendingUri = null;
    return pane.loadedView.open(uri);
  }
  pane.pendingUri = uri;
  showFocusedContent(pane.root, renderLoadingNotice());
  let view;
  try {
    view = await loadView(pane);
  } catch (error) {
    if (thisOpen !== pane.openCount) return;
    pane.onLoadFailed(error);
    const retry = () => openWhenLoaded(pane, uri);
    showFocusedContent(
      pane.root,
      renderLoadError({ onClose: pane.onClose, onRetry: retry }),
    );
    return;
  }
  if (thisOpen !== pane.openCount) return;
  pane.pendingUri = null;
  return view.open(uri);
}

/**
 * Close the pane: the real one when loaded, otherwise clear the notice and forget the
 * event waiting for the load.
 * @param {DeferredDetailPane} pane - the stand-in's state
 * @returns {void}
 */
function closePane(pane) {
  pane.openCount++;
  pane.pendingUri = null;
  if (pane.loadedView) pane.loadedView.close();
  else pane.root.replaceChildren();
}

/**
 * Create the stand-in for the event detail pane.
 * @param {{root: HTMLElement, loadDetailView: () => Promise<DetailView>,
 *   onClose: () => void, onLoadFailed: (error: unknown) => void}} options - the pane
 *   element; how to import and create the real view; what the error page's Back
 *   button does; how to tell the user the view could not be loaded
 * @returns {DetailView & {preload(): Promise<void>}} - the same methods as the real
 *   view, plus `preload`, which loads it ahead of use (and never rejects)
 * @throws {TypeError} when an option has the wrong type
 */
export function createDeferredDetailView(options) {
  checkDeferredDetailOptions(options);
  /** @type {DeferredDetailPane} */
  const pane = {
    root: options.root,
    loadViewOnce: createLazyLoader(options.loadDetailView),
    onClose: options.onClose,
    onLoadFailed: options.onLoadFailed,
    loadedView: null,
    pendingUri: null,
    openCount: 0,
  };
  return {
    open: (uri) => openWhenLoaded(pane, uri),
    close: () => closePane(pane),
    refreshActions: () => pane.loadedView?.refreshActions(),
    preload: async () => {
      try {
        await loadView(pane);
      } catch {
        /* a failed preload is retried when the pane is opened */
      }
    },
    get currentUri() {
      return pane.pendingUri ?? pane.loadedView?.currentUri ?? null;
    },
  };
}
