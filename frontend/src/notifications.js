/**
 * Moved to subscriptions/liveNotifications.js (and the modules it puts together:
 * notificationClient.js, notificationRequests.js, notificationPresenter.js and
 * lastSeenNotifications.js). This file only re-exports them, kept so app.js's import
 * keeps working until the app-shell refactor updates it.
 * @module notifications
 */
export { createNotifications } from "./subscriptions/liveNotifications.js";
export { backoffMs } from "./subscriptions/notificationClient.js";
export { mergeNotifications } from "./subscriptions/lastSeenNotifications.js";
