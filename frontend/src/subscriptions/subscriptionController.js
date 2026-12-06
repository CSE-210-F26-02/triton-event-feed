/**
 * What happens when someone presses Subscribe (#19), independent of any one view:
 *
 * - Logged in: save or delete the subscription record in their own account (on their
 *   PDS, the server that stores it) and report failures.
 * - Logged out: ask them to log in (`requestLogin`), return them to the event, and then
 *   finish the subscription. It only ever subscribes; if they turn out to be subscribed
 *   already (from another device), nothing is toggled off. Cancelling login does nothing.
 *
 * `requestLogin` is a hook so the login flow can change, e.g. from today's dialog to a
 * login page, without touching this module.
 * @module subscriptions/subscriptionController
 */
import { runInBackground } from "../util.js";
import { SubscriptionError } from "./subscriptionErrors.js";

export const LOGIN_TO_SUBSCRIBE_REASON = "Log in to subscribe to this event.";
export const SUBSCRIBED_TOAST =
  "Subscribed. You'll be notified when it changes.";
export const UNSUBSCRIBED_TOAST = "Unsubscribed.";
export const LOAD_FAILED_TOAST =
  "Could not load your subscriptions — check your connection.";
export const NETWORK_FAILED_TOAST =
  "Could not update your subscription — check your connection.";

/** Toast kind of a failure message. */
const ERROR_TOAST_KIND = "error";

/** The dependencies that must be functions. */
const REQUIRED_FUNCTION_DEPENDENCIES = Object.freeze([
  "isLoggedIn",
  "requestLogin",
  "openEvent",
  "toast",
]);

/**
 * Pure: user-facing message for a failed subscribe / unsubscribe.
 * @param {unknown} error - what the subscription store threw
 * @returns {string} - the store's own message for a SubscriptionError, otherwise the
 *   "check your connection" message
 */
export function subscriptionErrorMessage(error) {
  if (error instanceof SubscriptionError) return error.message;
  return NETWORK_FAILED_TOAST;
}

/**
 * @typedef {object} SubscriptionControllerDeps
 * @property {ReturnType<typeof import('./subscriptionStore.js').createSubscriptions>}
 *   subscriptions - the user's subscription store
 * @property {{askPermissionOnce(): Promise<void>}} [notifications] - asks for system
 *   notification permission after the first subscribe
 * @property {() => boolean} isLoggedIn - whether someone is logged in
 * @property {(request: import('../views/loginView.js').LoginRequest) => void}
 *   requestLogin - opens the login flow
 * @property {(uri: string) => void} openEvent - navigates to an event's detail page
 * @property {(message: string, options?: {kind?: string}) => void} toast - shows a
 *   message
 */

/**
 * Check the controller's dependencies before using them.
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @returns {void}
 * @throws {TypeError} when the store or a required function is missing
 */
function assertControllerDependencies(dependencies) {
  if (typeof dependencies?.subscriptions?.toggle !== "function")
    throw new TypeError("createSubscriptionController needs subscriptions");
  for (const dependencyName of REQUIRED_FUNCTION_DEPENDENCIES)
    if (typeof dependencies[dependencyName] !== "function")
      throw new TypeError(
        `createSubscriptionController needs ${dependencyName} to be a function`,
      );
}

/**
 * Run a subscription change, toasting the outcome; asks for notification permission
 * after a successful subscribe.
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @param {() => Promise<boolean>} change - the change (resolves to the new state)
 * @returns {Promise<boolean|null>} - the new state, or null when it failed
 */
async function attemptChange(dependencies, change) {
  try {
    const subscribed = await change();
    dependencies.toast(subscribed ? SUBSCRIBED_TOAST : UNSUBSCRIBED_TOAST);
    if (subscribed && dependencies.notifications)
      runInBackground(
        dependencies.notifications.askPermissionOnce(),
        "Asking for notification permission",
      );
    return subscribed;
  } catch (error) {
    dependencies.toast(subscriptionErrorMessage(error), {
      kind: ERROR_TOAST_KIND,
    });
    return null;
  }
}

/**
 * Reload the user's subscriptions from their PDS, toasting a failure.
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @returns {Promise<boolean>} - true on success
 */
async function reloadSubscriptions(dependencies) {
  try {
    await dependencies.subscriptions.load();
    return true;
  } catch {
    dependencies.toast(LOAD_FAILED_TOAST, { kind: ERROR_TOAST_KIND });
    return false;
  }
}

/**
 * After a login started by Subscribe: back to the event, then make sure it's on.
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @param {object} event - the EventView the user wanted to subscribe to
 * @returns {Promise<void>} - resolves once the subscription is on (or failed)
 */
async function subscribeAfterLogin(dependencies, event) {
  dependencies.openEvent(event.uri);
  if (!(await reloadSubscriptions(dependencies))) return;
  if (dependencies.subscriptions.has(event.uri)) return;
  await attemptChange(dependencies, () =>
    dependencies.subscriptions.subscribe(event),
  );
}

/**
 * Subscribe button handler: toggle when logged in, otherwise log in first.
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @param {object} event - the EventView
 * @returns {Promise<boolean|null>} - the new state; null when it failed or login is
 *   pending
 */
async function toggleSubscription(dependencies, event) {
  if (dependencies.isLoggedIn())
    return attemptChange(dependencies, () =>
      dependencies.subscriptions.toggle(event),
    );
  dependencies.requestLogin({
    reason: LOGIN_TO_SUBSCRIBE_REASON,
    onLoggedIn: () => subscribeAfterLogin(dependencies, event),
  });
  return null;
}

/**
 * Unsubscribe by URI only (for events that could not be loaded).
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @param {string} uri - the event's AT URI
 * @returns {Promise<boolean|null>} - false once unsubscribed; null when it failed or
 *   nobody is logged in
 */
function unsubscribeByUri(dependencies, uri) {
  if (!dependencies.isLoggedIn()) return Promise.resolve(null);
  return attemptChange(dependencies, () =>
    dependencies.subscriptions.unsubscribe(uri),
  );
}

/**
 * Create the controller.
 * @param {SubscriptionControllerDeps} dependencies - the dependencies
 * @returns {{toggle(event: object): Promise<boolean|null>,
 *   unsubscribe(uri: string): Promise<boolean|null>, reload(): Promise<boolean>}} -
 *   the Subscribe button, unsubscribe-by-URI and reload handlers
 * @throws {TypeError} when a dependency is missing
 */
export function createSubscriptionController(dependencies) {
  assertControllerDependencies(dependencies);
  return {
    toggle: (event) => toggleSubscription(dependencies, event),
    unsubscribe: (uri) => unsubscribeByUri(dependencies, uri),
    reload: () => reloadSubscriptions(dependencies),
  };
}
