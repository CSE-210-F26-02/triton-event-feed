/**
 * Which live notifications the user has already seen: the pure "keep only the new ones"
 * merge, and the newest seen notification id remembered per subscriber (their DID) in
 * localStorage, so a reload or a reconnect catches up without repeating old toasts.
 * @module subscriptions/lastSeenNotifications
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "../browserStorageKeyPrefix.js";
import { storageGet, storageSet } from "../util.js";

/**
 * Prefix of the per-subscriber "newest notification id seen" storage key. The stored
 * key is "cm:last-notification-id:<DID>", as before this module existed.
 */
export const LAST_SEEN_NOTIFICATION_KEY_PREFIX = `${BROWSER_STORAGE_KEY_PREFIX}last-notification-id`;

/** Separates the key prefix from the subscriber's DID. */
const STORAGE_KEY_SEPARATOR = ":";

/**
 * Keep the notifications newer than the last seen id, without duplicates, oldest first.
 * @param {number|null} lastSeenId - the newest id already delivered, or null when none
 * @param {unknown} receivedNotifications - notifications from the stream or a catch-up
 *   (anything that is not a list, and any entry without a numeric id, is ignored)
 * @returns {{fresh: object[], lastId: number|null}} - the new notifications, and the
 *   newest id after delivering them (unchanged when nothing is new)
 */
export function mergeNotifications(lastSeenId, receivedNotifications) {
  const seenIds = new Set();
  const fresh = (
    Array.isArray(receivedNotifications) ? receivedNotifications : []
  )
    .filter(
      (notification) =>
        typeof notification?.id === "number" &&
        (lastSeenId == null || notification.id > lastSeenId),
    )
    .filter(
      (notification) =>
        !seenIds.has(notification.id) && seenIds.add(notification.id),
    )
    .sort(
      (firstNotification, secondNotification) =>
        firstNotification.id - secondNotification.id,
    );
  const newestId = fresh.length ? fresh[fresh.length - 1].id : lastSeenId;
  return { fresh, lastId: newestId };
}

/**
 * The storage key of one subscriber's last seen notification id.
 * @param {string} subscriberId - the subscriber's DID
 * @returns {string} - e.g. "cm:last-notification-id:did:plc:abc"
 */
export const lastSeenNotificationKey = (subscriberId) =>
  `${LAST_SEEN_NOTIFICATION_KEY_PREFIX}${STORAGE_KEY_SEPARATOR}${subscriberId}`;

/**
 * Turn a stored id back into a number.
 * @param {string|null} storedValue - what storage held
 * @returns {number|null} - the id, or null when nothing (or garbage) was stored
 */
function parseStoredId(storedValue) {
  const parsedNumber = storedValue == null ? Number.NaN : Number(storedValue);
  return Number.isFinite(parsedNumber) ? parsedNumber : null;
}

/**
 * Whether a value can name a subscriber in a storage key.
 * @param {unknown} subscriberId - the candidate DID
 * @returns {boolean} - true for a non-empty string
 */
const isSubscriberId = (subscriberId) =>
  typeof subscriberId === "string" && subscriberId !== "";

/**
 * Create the per-subscriber store of the last seen notification id.
 * @param {Storage|null} storage - where ids are kept (null: nothing is remembered)
 * @returns {{read(subscriberId: string): number|null,
 *   write(subscriberId: string, notificationId: number|null): boolean}} - `read` gives
 *   the remembered id (null when none); `write` remembers one (null forgets it) and
 *   returns false when it could not be saved
 */
export function createLastSeenNotificationStore(storage) {
  return {
    read: (subscriberId) =>
      isSubscriberId(subscriberId)
        ? parseStoredId(
            storageGet(storage, lastSeenNotificationKey(subscriberId)),
          )
        : null,
    write(subscriberId, notificationId) {
      if (!isSubscriberId(subscriberId)) return false;
      const storedValue = Number.isFinite(notificationId)
        ? String(notificationId)
        : null;
      return storageSet(
        storage,
        lastSeenNotificationKey(subscriberId),
        storedValue,
      );
    },
  };
}
