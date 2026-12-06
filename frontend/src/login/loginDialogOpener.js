/**
 * Opens the login dialog, building it the first time: opening it loads the login code
 * (and restores sessions) when startup skipped that for a logged-out visitor, and the
 * dialog's own view (views/loginView.js), so neither is in the page's first download.
 * Should that load find a saved login after all, the user is shown as logged in
 * instead of being asked to log in again.
 * @module login/loginDialogOpener
 */
import { createLazyLoader } from "../util.js";

/**
 * Load the login dialog's view module (the default for importLoginView).
 * @returns {Promise<{createLoginView: Function}>} - the views/loginView.js module
 */
const importLoginViewModule = () => import("../views/loginView.js");

/**
 * Check the options of createLoginDialogOpener.
 * @param {{loginMethods: unknown, onLoggedIn: unknown, onLoadFailed: unknown,
 *   importLoginView: unknown}} options - the options as passed in
 * @returns {void}
 * @throws {TypeError} when an option has the wrong type
 */
function checkOpenerOptions({
  loginMethods,
  onLoggedIn,
  onLoadFailed,
  importLoginView,
}) {
  if (typeof loginMethods?.load !== "function")
    throw new TypeError("createLoginDialogOpener needs the login methods");
  for (const [name, value] of Object.entries({
    onLoggedIn,
    onLoadFailed,
    importLoginView,
  }))
    if (typeof value !== "function")
      throw new TypeError(`createLoginDialogOpener needs an ${name} function`);
}

/**
 * Create the login dialog opener.
 * @param {{loginMethods: import('./deferredLoginMethods.js').DeferredLoginMethods,
 *   onLoggedIn: () => Promise<void>, onLoadFailed: (error: unknown) => void,
 *   importLoginView?: () => Promise<{createLoginView: Function}>}} options - the login
 *   methods; what to do once someone is logged in (also when the load found a saved
 *   login); how to tell the user the dialog could not load (offline, not cached); and,
 *   for tests, how the dialog's view module is loaded
 * @returns {{open(request?: {reason?: string}): Promise<void>}} - opens the dialog
 *   (`reason` says why a login is needed)
 * @throws {TypeError} when an option has the wrong type
 */
export function createLoginDialogOpener({
  loginMethods,
  onLoggedIn,
  onLoadFailed,
  importLoginView = importLoginViewModule,
}) {
  checkOpenerOptions({
    loginMethods,
    onLoggedIn,
    onLoadFailed,
    importLoginView,
  });
  const loadLoginView = createLazyLoader(async () => {
    const [{ createLoginView }] = await Promise.all([
      importLoginView(),
      loginMethods.load(),
    ]);
    return createLoginView({ methods: loginMethods.all, onLoggedIn });
  });
  return {
    async open(request) {
      let loginView;
      try {
        loginView = await loadLoginView();
      } catch (error) {
        onLoadFailed(error);
        return;
      }
      if (loginMethods.active) {
        // A saved login was found: skip the dialog, but still do what it was opened
        // for (e.g. open the Create event form).
        await onLoggedIn();
        return request?.onLoggedIn?.();
      }
      loginView.open(request);
    },
  };
}
