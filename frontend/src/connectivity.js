/**
 * Whether the browser has a network connection (#30: offline support).
 *
 * The browser's own answer (navigator.onLine and its "online" / "offline" events) is
 * one-sided: "offline" is certain, while "online" only means a network is connected (a
 * campus WiFi that lets nothing through still counts). So the app uses it for what it is
 * sure of: showing the offline banner and holding back actions that need a connection.
 * Requests that fail while "online" are still answered from the saved copies (api.js,
 * sw.js), and the list says so.
 * @module connectivity
 */

/** The window events fired when the browser loses or regains its network. */
export const CONNECTIVITY_EVENT_NAMES = Object.freeze({
  online: "online",
  offline: "offline",
});

/**
 * Whether the browser says it is online. Only an explicit `onLine: false` counts as
 * offline: a browser without the property (or a test without a navigator) is assumed
 * online, so nothing is held back by mistake.
 * @param {{onLine?: boolean}|undefined} [navigatorObject] - the browser's navigator
 * @returns {boolean} - false only when the browser reports being offline
 */
export const isBrowserOnline = (navigatorObject = globalThis.navigator) =>
  navigatorObject?.onLine !== false;

/**
 * Call `onChange` each time the browser goes offline or comes back online.
 * @param {(online: boolean) => void} onChange - receives true when back online, false
 *   when offline
 * @param {{eventTarget?: EventTarget}} [options] - where "online" and "offline" are
 *   fired (the window; tests pass their own)
 * @returns {() => void} - stops watching
 * @throws {TypeError} when onChange is not a function
 */
export function watchConnectivity(
  onChange,
  { eventTarget = globalThis.window } = {},
) {
  if (typeof onChange !== "function")
    throw new TypeError("watchConnectivity needs an onChange function");
  if (typeof eventTarget?.addEventListener !== "function") return () => {};
  const reportOnline = () => onChange(true);
  const reportOffline = () => onChange(false);
  eventTarget.addEventListener(CONNECTIVITY_EVENT_NAMES.online, reportOnline);
  eventTarget.addEventListener(CONNECTIVITY_EVENT_NAMES.offline, reportOffline);
  return () => {
    eventTarget.removeEventListener(
      CONNECTIVITY_EVENT_NAMES.online,
      reportOnline,
    );
    eventTarget.removeEventListener(
      CONNECTIVITY_EVENT_NAMES.offline,
      reportOffline,
    );
  };
}
