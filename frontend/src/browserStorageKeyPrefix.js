/**
 * The prefix of every key this app keeps in the browser's localStorage and
 * sessionStorage, so its saved state never collides with another app on the same site.
 *
 * Its value, "cm:", comes from the app's earlier name (Community Map). It is kept as it
 * is because changing it would make every browser forget what it saved under the old
 * keys (last notification seen, login sessions, cached events). Modules build their keys
 * from this constant instead of spelling the prefix out.
 * @module browserStorageKeyPrefix
 */

/** Start of every browser storage key the app writes, e.g. "cm:notify-asked". */
export const BROWSER_STORAGE_KEY_PREFIX = "cm:";
