/**
 * Holds back the actions that write over the network (posting, editing, deleting,
 * creating a group, subscribing) while the browser is offline, and tells the user why
 * instead (#30). Reading works offline from the saved copies; a write cannot, and
 * starting one would only end in a network error after the user filled in a form.
 *
 * app.js wraps each action's entry point with `guard`, so the views stay unaware of the
 * connection: their buttons are only dimmed (views/connectionRequired.js).
 * @module connectionGuard
 */

/** The actions that need a connection: the keys of CONNECTION_REQUIRED_MESSAGES. */
export const CONNECTION_REQUIRED_ACTIONS = Object.freeze({
  postEvent: "postEvent",
  editEvent: "editEvent",
  deleteEvent: "deleteEvent",
  createGroup: "createGroup",
  subscribe: "subscribe",
});

/** Ends every message: what the user can do about it. */
const RETRY_WHEN_ONLINE_HINT =
  "You're offline — try again once you're back online.";

/** What the user is told when they start each action while offline. */
export const CONNECTION_REQUIRED_MESSAGES = Object.freeze({
  [CONNECTION_REQUIRED_ACTIONS.postEvent]: `Posting an event needs a connection. ${RETRY_WHEN_ONLINE_HINT}`,
  [CONNECTION_REQUIRED_ACTIONS.editEvent]: `Editing an event needs a connection. ${RETRY_WHEN_ONLINE_HINT}`,
  [CONNECTION_REQUIRED_ACTIONS.deleteEvent]: `Deleting an event needs a connection. ${RETRY_WHEN_ONLINE_HINT}`,
  [CONNECTION_REQUIRED_ACTIONS.createGroup]: `Creating a group needs a connection. ${RETRY_WHEN_ONLINE_HINT}`,
  [CONNECTION_REQUIRED_ACTIONS.subscribe]: `Subscribing and unsubscribing need a connection. ${RETRY_WHEN_ONLINE_HINT}`,
});

/**
 * The message for an action, checked: a misspelt action name is a programming error,
 * caught when the action is wrapped rather than when a user clicks it.
 * @param {string} actionName - a CONNECTION_REQUIRED_ACTIONS value
 * @returns {string} - what the user is told while offline
 * @throws {TypeError} when the action is not one of CONNECTION_REQUIRED_ACTIONS
 */
export function connectionRequiredMessage(actionName) {
  if (!Object.hasOwn(CONNECTION_REQUIRED_MESSAGES, actionName))
    throw new TypeError(`Unknown connection-required action: ${actionName}`);
  return CONNECTION_REQUIRED_MESSAGES[actionName];
}

/**
 * @typedef {object} ConnectionGuard
 * @property {(actionName: string) => boolean} allows - true when online; otherwise
 *   explains why the action cannot start, and returns false
 * @property {<Arguments extends unknown[], Result>(actionName: string,
 *   action: (...actionArguments: Arguments) => Result) =>
 *   ((...actionArguments: Arguments) => (Result|undefined))} guard - wraps an action so
 *   it only runs while online (it returns undefined when held back)
 */

/**
 * Create the guard.
 * @param {{isOnline: () => boolean, explain: (message: string) => void}} dependencies -
 *   whether the browser is online now, and how to tell the user (a toast)
 * @returns {ConnectionGuard} - the guard
 * @throws {TypeError} when a dependency is not a function
 */
export function createConnectionGuard({ isOnline, explain } = {}) {
  if (typeof isOnline !== "function" || typeof explain !== "function")
    throw new TypeError(
      "createConnectionGuard needs isOnline and explain functions",
    );
  const allows = (actionName) => {
    const message = connectionRequiredMessage(actionName);
    if (isOnline()) return true;
    explain(message);
    return false;
  };
  const guard = (actionName, action) => {
    connectionRequiredMessage(actionName); // fail now for an unknown action
    if (typeof action !== "function")
      throw new TypeError(`guard needs a function for ${actionName}`);
    return (...actionArguments) =>
      allows(actionName) ? action(...actionArguments) : undefined;
  };
  return { allows, guard };
}
