/**
 * How a live notification is shown to the user: always as a toast in the page, and also
 * as a system notification when the tab is hidden and the user allowed them. Also asks
 * for that permission, once per browser (the first time someone subscribes).
 *
 * The notification client (notificationClient.js) only decides which notifications are
 * new; this module is the one place that knows how they look.
 * @module subscriptions/notificationPresenter
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "../browserStorageKeyPrefix.js";
import { PRODUCT_NAME } from "../productName.js";
import { storageGet, storageSet } from "../util.js";

/**
 * Storage key remembering that permission was already asked in this browser. The
 * stored key is "cm:notify-asked", as before this module existed.
 */
export const NOTIFICATION_PERMISSION_ASKED_KEY = `${BROWSER_STORAGE_KEY_PREFIX}notify-asked`;

/** Value stored under NOTIFICATION_PERMISSION_ASKED_KEY once permission was asked. */
const PERMISSION_ASKED_VALUE = "1";

/** Title of system notifications. */
export const SYSTEM_NOTIFICATION_TITLE = PRODUCT_NAME;

/**
 * Start of a system notification's tag, followed by the notification id. The system
 * shows one notification per tag, so the same notification never appears twice.
 */
export const SYSTEM_NOTIFICATION_TAG_PREFIX = "cm-";

/** Notification.permission once the user allowed system notifications. */
const PERMISSION_GRANTED = "granted";

/** Notification.permission while the user has not answered yet. */
const PERMISSION_NOT_ASKED_YET = "default";

/**
 * Whether the page is in a background tab (default for isPageHidden).
 * @returns {boolean} - true while the document is hidden
 */
const isDocumentHidden = () => globalThis.document?.hidden === true;

/**
 * Show a system notification, if the platform allows one from the page.
 * @param {typeof Notification} NotificationImplementation - the Notification class
 * @param {{id: number, message: string}} notification - what to show
 * @returns {void}
 */
function showSystemNotification(NotificationImplementation, notification) {
  try {
    new NotificationImplementation(SYSTEM_NOTIFICATION_TITLE, {
      body: notification.message,
      tag: `${SYSTEM_NOTIFICATION_TAG_PREFIX}${notification.id}`,
    });
  } catch {
    /* some platforms only allow notifications from a service worker */
  }
}

/**
 * Ask for system-notification permission unless it was answered or asked already.
 * @param {typeof Notification|null} NotificationImplementation - the Notification class
 * @param {Storage|null} storage - remembers that it was asked
 * @returns {Promise<void>} - resolves once the user answered (or it was not asked)
 */
async function askPermissionOnce(NotificationImplementation, storage) {
  if (NotificationImplementation?.permission !== PERMISSION_NOT_ASKED_YET)
    return;
  if (storageGet(storage, NOTIFICATION_PERMISSION_ASKED_KEY)) return;
  storageSet(
    storage,
    NOTIFICATION_PERMISSION_ASKED_KEY,
    PERMISSION_ASKED_VALUE,
  );
  try {
    await NotificationImplementation.requestPermission();
  } catch {
    /* the browser refused to ask; nothing else to do */
  }
}

/**
 * Create the presenter.
 * @param {{toast?: (message: string) => void,
 *   NotificationImplementation?: typeof Notification|null, storage?: Storage|null,
 *   isPageHidden?: () => boolean}} [options] - `toast` shows a message in the page;
 *   `NotificationImplementation` is the browser's Notification class (null: no system
 *   notifications); `storage` remembers that permission was asked; `isPageHidden`
 *   tells whether the tab is in the background
 * @returns {{show(notification: {id: number, message: string}): void,
 *   askPermissionOnce(): Promise<void>}} - the presenter
 * @throws {TypeError} when toast or isPageHidden is not a function
 */
export function createNotificationPresenter({
  toast = () => {},
  NotificationImplementation = null,
  storage = null,
  isPageHidden = isDocumentHidden,
} = {}) {
  if (typeof toast !== "function" || typeof isPageHidden !== "function")
    throw new TypeError(
      "createNotificationPresenter needs toast and isPageHidden to be functions",
    );
  return {
    show(notification) {
      toast(notification.message);
      if (!isPageHidden()) return;
      if (NotificationImplementation?.permission !== PERMISSION_GRANTED) return;
      showSystemNotification(NotificationImplementation, notification);
    },
    askPermissionOnce: () =>
      askPermissionOnce(NotificationImplementation, storage),
  };
}
