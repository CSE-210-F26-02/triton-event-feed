/**
 * Small generic utilities.
 * @module util
 */

/**
 * Debounce a function.
 * @template {(...a: any[]) => void} F
 * @param {F} callback
 * @param {number} delayMs
 * @returns {F & {cancel: () => void}}
 */
export function debounce(callback, delayMs) {
  let timer;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => callback(...args), delayMs);
  };
  debounced.cancel = () => clearTimeout(timer);
  return debounced;
}

const RANDOM_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const DEFAULT_RANDOM_ID_LENGTH = 16;

/**
 * Random lowercase base32 id drawn from the Web Crypto CSPRNG.
 * There is deliberately no `Math.random` fallback: ids may identify subscribers,
 * so a predictable generator is unsafe. Web Crypto exists in every supported
 * browser and in Node 19+.
 * @param {number} [length=16] number of characters (a positive integer)
 * @param {{getRandomValues?: Function}|undefined} [cryptoImpl=globalThis.crypto]
 * @returns {string}
 * @throws {RangeError} when `length` is not a positive integer
 * @throws {Error} when no secure random number generator is available
 */
export function randomId(
  length = DEFAULT_RANDOM_ID_LENGTH,
  cryptoImpl = globalThis.crypto,
) {
  if (!Number.isInteger(length) || length <= 0)
    throw new RangeError(
      `randomId length must be a positive integer, got ${length}`,
    );
  if (typeof cryptoImpl?.getRandomValues !== "function")
    throw new Error("randomId requires crypto.getRandomValues (Web Crypto)");
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(length));
  // 256 is a multiple of the 32-letter alphabet, so the modulo adds no bias.
  return Array.from(
    bytes,
    (byte) => RANDOM_ID_ALPHABET[byte % RANDOM_ID_ALPHABET.length],
  ).join("");
}

/**
 * Start an async task without waiting for it ("fire and forget"), and log it if it
 * fails, so a rejection is never silently dropped. Use for work whose result the
 * caller does not need, such as refreshing data in the background.
 * @param {Promise<unknown>|unknown} task the promise (or value) the task returned
 * @param {string} description what the task does, for the log, e.g. "Loading events"
 * @param {{logError?: (message: string, error: unknown) => void}} [options]
 *   logError defaults to console.error (tests pass a spy)
 * @returns {void}
 */
export function runInBackground(
  task,
  description,
  { logError = console.error } = {},
) {
  Promise.resolve(task).catch((error) =>
    logError(`${description} failed:`, error),
  );
}

/**
 * Wait for a task to finish (either way), but no longer than `maxWaitMs`. Used to let
 * the first screen's requests go first without letting a slow one hold up what follows.
 * @param {Promise<unknown>|unknown} task - what to wait for
 * @param {number} maxWaitMs - the longest wait, in milliseconds (at least 0)
 * @returns {Promise<void>} - resolves when the task settles or time runs out; never
 *   rejects
 * @throws {TypeError} when maxWaitMs is not a number of 0 or more
 */
export function settledOrTimedOut(task, maxWaitMs) {
  if (!Number.isFinite(maxWaitMs) || maxWaitMs < 0)
    throw new TypeError("settledOrTimedOut needs a wait of 0 ms or more");
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(resolve, maxWaitMs);
  });
  const settled = Promise.resolve(task).then(
    () => {},
    () => {},
  );
  return Promise.race([settled, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * Wrap a loader (usually `() => import("./module.js")`) so it runs once, on first use:
 * every caller shares that one load. A failed load (e.g. offline before the file was
 * cached) is forgotten, so the next call tries again instead of failing forever.
 * Used to keep features the first screen does not need (login, the compose form, the
 * lexicon validator) out of the page's first download.
 * @template T
 * @param {() => Promise<T>} load - starts the load
 * @returns {() => Promise<T>} - resolves with what `load` resolved with
 * @throws {TypeError} when `load` is not a function
 */
export function createLazyLoader(load) {
  if (typeof load !== "function")
    throw new TypeError("createLazyLoader needs a function that loads");
  let pendingLoad = null;
  return () => {
    pendingLoad ??= Promise.resolve()
      .then(load)
      .catch((error) => {
        pendingLoad = null;
        throw error;
      });
    return pendingLoad;
  };
}

/**
 * Safely obtain a Web Storage object (access itself can throw in private modes).
 * @param {'localStorage'|'sessionStorage'} name
 * @returns {Storage|null}
 */
export function getStorage(name) {
  try {
    return globalThis[name] ?? null;
  } catch {
    return null;
  }
}

/**
 * Storage read that never throws.
 * @param {Storage|null} storage
 * @param {string} key
 * @returns {string|null}
 */
export function storageGet(storage, key) {
  try {
    return storage ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

/**
 * Storage write that never throws. Returns false if it failed.
 * @param {Storage|null} storage
 * @param {string} key
 * @param {string|null} value null removes the key
 * @returns {boolean}
 */
export function storageSet(storage, key, value) {
  try {
    if (!storage) return false;
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
