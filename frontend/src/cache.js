/**
 * Small localStorage-backed response cache. Every storage access is guarded.
 * @module cache
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "./browserStorageKeyPrefix.js";
import { getStorage, storageGet, storageSet } from "./util.js";

/** Start of every key the response cache stores by default: "cm:cache:". */
export const DEFAULT_CACHE_KEY_PREFIX = `${BROWSER_STORAGE_KEY_PREFIX}cache:`;

/**
 * @typedef {{value: any, savedAt: number}} CacheEntry
 * @typedef {{get(key: string): CacheEntry|null, set(key: string, value: any): boolean,
 *            remove(key: string): void, clear(): void}} Cache
 */

/**
 * Create a cache.
 * @param {{storage?: Storage|null, prefix?: string, now?: () => number}} [options] -
 *   where entries are kept (default localStorage; null caches nothing), the key prefix
 *   that marks this cache's entries, and the clock stamped on each entry
 * @returns {Cache} - get/set/remove/clear over that storage
 */
export function createCache({
  storage = getStorage("localStorage"),
  prefix = DEFAULT_CACHE_KEY_PREFIX,
  now = Date.now,
} = {}) {
  const keyOf = (key) => prefix + key;

  /**
   * Read an entry.
   * @param {string} key - the entry's key (without the prefix)
   * @returns {CacheEntry|null} - the entry, or null when missing or unreadable
   */
  function get(key) {
    const storedJson = storageGet(storage, keyOf(key));
    if (!storedJson) return null;
    try {
      const entry = JSON.parse(storedJson);
      return entry && "value" in entry ? entry : null;
    } catch {
      return null;
    }
  }

  /**
   * Save an entry, stamped with the current time. When storage is full, this cache's
   * old entries are dropped and the save is tried once more.
   * @param {string} key - the entry's key (without the prefix)
   * @param {any} value - any JSON-serializable value
   * @returns {boolean} - true when the entry was saved
   */
  function set(key, value) {
    const serializedEntry = JSON.stringify({ value, savedAt: now() });
    if (storageSet(storage, keyOf(key), serializedEntry)) return true;
    clear(); // probably quota: drop our old entries and retry once
    return storageSet(storage, keyOf(key), serializedEntry);
  }

  /**
   * Delete one entry.
   * @param {string} key - the entry's key (without the prefix)
   * @returns {void}
   */
  function remove(key) {
    storageSet(storage, keyOf(key), null);
  }

  /**
   * Delete every entry of this cache (other keys in the storage are kept).
   * @returns {void}
   */
  function clear() {
    try {
      // Storage has no iterator, and removing keys renumbers them, so walk the
      // indexes backwards (an index loop is the only way to visit every key).
      for (let index = storage.length - 1; index >= 0; index--) {
        const storageKey = storage.key(index);
        if (storageKey && storageKey.startsWith(prefix))
          storage.removeItem(storageKey);
      }
    } catch {
      /* storage unavailable */
    }
  }

  return { get, set, remove, clear };
}
