/**
 * Stand-ins for views that are loaded the first time they are used.
 *
 * Some views are not needed for the first screen and bring large libraries: the
 * compose form needs the lexicon validator, and the login dialog needs the Bluesky
 * login libraries. The app gets a stand-in with the same methods instead; calling one
 * loads the real view once (with import()), then forwards the call. This keeps those
 * libraries out of the page's first download (see vite.config.mjs and app.js).
 * @module deferredView
 */
import { createLazyLoader } from "./util.js";

/** Shown when a view could not be loaded (usually offline before it was cached). */
export const VIEW_UNAVAILABLE_MESSAGE =
  "That part of the app could not be loaded. Check your connection and try again.";

/**
 * Check the options of createDeferredView.
 * @param {{loadView: unknown, methodNames: unknown, onLoadFailed: unknown}} options - the
 *   options as passed in (untrusted until checked)
 * @returns {void}
 * @throws {TypeError} when an option has the wrong type
 */
function checkDeferredViewOptions({ loadView, methodNames, onLoadFailed }) {
  if (typeof loadView !== "function")
    throw new TypeError("createDeferredView needs a loadView function");
  if (typeof onLoadFailed !== "function")
    throw new TypeError("createDeferredView needs an onLoadFailed function");
  const isNameList =
    Array.isArray(methodNames) &&
    methodNames.length > 0 &&
    methodNames.every((name) => typeof name === "string" && name);
  if (!isNameList)
    throw new TypeError("createDeferredView needs the view's method names");
}

/**
 * Create a stand-in for a view that is loaded on first use.
 * @param {{loadView: () => Promise<Record<string, Function>>, methodNames: string[],
 *   onLoadFailed: (error: unknown) => void}} options - `loadView` imports and creates
 *   the real view; `methodNames` are the methods the app calls on it; `onLoadFailed`
 *   tells the user when loading failed (the next call tries again)
 * @returns {Record<string, (...args: any[]) => Promise<any>>} - one async method per
 *   name, resolving with what the real method returned (undefined when loading failed)
 * @throws {TypeError} when an option has the wrong type
 */
export function createDeferredView({ loadView, methodNames, onLoadFailed }) {
  checkDeferredViewOptions({ loadView, methodNames, onLoadFailed });
  const loadViewOnce = createLazyLoader(loadView);
  const callOnLoadedView = async (methodName, methodArguments) => {
    let view;
    try {
      view = await loadViewOnce();
    } catch (error) {
      onLoadFailed(error);
      return undefined;
    }
    return view[methodName](...methodArguments);
  };
  return Object.fromEntries(
    methodNames.map((methodName) => [
      methodName,
      (...methodArguments) => callOnLoadedView(methodName, methodArguments),
    ]),
  );
}
