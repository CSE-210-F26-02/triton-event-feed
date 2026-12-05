/**
 * A minimal publish/subscribe channel for one kind of app-wide happening, such as
 * "the user logged in or out" or "an event was saved".
 *
 * Signals let modules react to each other without holding references to each other:
 * the module that notices something emits, and every interested module subscribes. That
 * is how app.js wires modules that would otherwise need each other at creation time
 * (e.g. the compose form and the detail pane each react to the other's actions).
 * @module signal
 */

/**
 * @template Value
 * @typedef {object} Signal
 * @property {(listener: (value: Value) => (void|Promise<void>)) => (() => void)} subscribe
 *   - adds a listener and returns a function that removes it again
 * @property {(value: Value) => Promise<void>} emit - calls every listener with value and
 *   resolves once all of them (including async ones) have finished; rejects with the
 *   first listener error
 */

/**
 * Create a signal with no listeners.
 * @template Value
 * @returns {Signal<Value>} - the new signal
 */
export function createSignal() {
  const listeners = new Set();
  return {
    subscribe(listener) {
      if (typeof listener !== "function")
        throw new TypeError("A signal listener must be a function");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async emit(value) {
      // Copy first, so a listener that unsubscribes does not skip the next one.
      await Promise.all(
        [...listeners].map(async (listener) => listener(value)),
      );
    },
  };
}
