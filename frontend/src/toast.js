/**
 * Accessible toast messages rendered into an aria-live region.
 * @module toast
 */
import { createElementTree } from "./dom.js";

/**
 * Create the function that shows a toast: a short message screen readers announce,
 * removed again after a while.
 * @param {HTMLElement} liveRegion - element with aria-live="polite"
 * @param {{timeoutMs?: number}} [options] - how long each message stays on screen
 * @returns {(message: string, options?: {kind?: 'info'|'error'}) => void} - shows one
 *   message ("error" messages are styled as errors)
 */
export function createToaster(liveRegion, { timeoutMs = 5000 } = {}) {
  return (message, { kind = "info" } = {}) => {
    const toastElement = createElementTree(
      "div",
      { class: `toast toast--${kind}` },
      message,
    );
    liveRegion.append(toastElement);
    setTimeout(() => toastElement.remove(), timeoutMs);
  };
}
