/**
 * The notification client's requests to our backend, each proven with a fresh service
 * auth token from the user's own PDS (serviceAuth.js, through `getAuthToken`): only the
 * account itself may read its notifications.
 *
 * The live stream cannot send headers (EventSource), so it is opened with a one-time
 * ticket that a token buys first (POST /api/notifications/stream-ticket). Missed
 * notifications are fetched with the token in a header (GET /api/notifications).
 * @module subscriptions/notificationRequests
 */

/**
 * The parts of the AppView client (api.js) these requests use.
 * @typedef {object} NotificationApi
 * @property {(subscriberId: string, sinceId: number|null, authToken: string) =>
 *   Promise<{data: unknown}>} notifications - the notifications after `sinceId`
 * @property {(subscriberId: string, authToken: string) =>
 *   Promise<{ticket?: unknown}>} notificationStreamTicket - buys a stream ticket
 * @property {(subscriberId: string, ticket: string) => string} notificationStreamUrl -
 *   the live stream's URL, with its ticket
 */

/**
 * Says whether the answer is still wanted, e.g. "is this account still the one being
 * watched?", checked between the steps of a request.
 * @callback StillWantedCheck
 * @returns {boolean} - false to drop the answer
 */

/**
 * Create the requests.
 * @param {{api: NotificationApi,
 *   getAuthToken: (subscriberId: string) => Promise<string|null>}} options -
 *   `getAuthToken` gives a fresh service auth token for that DID, or null when there is
 *   none (e.g. logged out), in which case nothing is requested
 * @returns {{buyStreamTicket(subscriberId: string): Promise<string|null>,
 *   fetchMissedNotifications(subscriberId: string, sinceId: number|null,
 *   isStillWanted?: StillWantedCheck): Promise<{missedNotifications: unknown}|null>,
 *   streamUrl(subscriberId: string, ticket: string): string}} - `buyStreamTicket`
 *   resolves to null without a token or a ticket; `fetchMissedNotifications` resolves
 *   to what the backend sent, or null without a token or once the answer is no
 *   longer wanted
 * @throws {TypeError} when api or getAuthToken is missing
 */
export function createNotificationRequests({ api, getAuthToken } = {}) {
  if (typeof getAuthToken !== "function")
    throw new TypeError("createNotifications needs getAuthToken");
  if (!api || typeof api !== "object")
    throw new TypeError("createNotifications needs the api client");
  return {
    buyStreamTicket: (subscriberId) =>
      buyStreamTicket(api, getAuthToken, subscriberId),
    fetchMissedNotifications: (subscriberId, sinceId, isStillWanted) =>
      fetchMissedNotifications(
        { api, getAuthToken },
        { subscriberId, sinceId, isStillWanted },
      ),
    streamUrl: (subscriberId, ticket) =>
      api.notificationStreamUrl(subscriberId, ticket),
  };
}

/**
 * Buy a one-time ticket for an account's live stream with a service auth token.
 * @param {NotificationApi} api - the AppView client
 * @param {(subscriberId: string) => Promise<string|null>} getAuthToken - gives tokens
 * @param {string} subscriberId - the account's DID
 * @returns {Promise<string|null>} - the ticket, or null without a token or a ticket
 * @throws {Error} when the backend refuses the token or cannot be reached
 */
async function buyStreamTicket(api, getAuthToken, subscriberId) {
  const authToken = await getAuthToken(subscriberId);
  if (!authToken) return null;
  const issuedTicket = await api.notificationStreamTicket(
    subscriberId,
    authToken,
  );
  return typeof issuedTicket?.ticket === "string" && issuedTicket.ticket
    ? issuedTicket.ticket
    : null;
}

/**
 * Fetch the notifications an account missed, with a service auth token.
 * @param {{api: NotificationApi,
 *   getAuthToken: (subscriberId: string) => Promise<string|null>}} services - the
 *   AppView client and the token source
 * @param {{subscriberId: string, sinceId: number|null,
 *   isStillWanted?: StillWantedCheck}} request - whose notifications, after which id
 *   (null: all of them), and whether the answer is still wanted
 * @returns {Promise<{missedNotifications: unknown}|null>} - the notifications as the
 *   backend sent them (not checked here), or null without a token or once they are no
 *   longer wanted
 * @throws {Error} when the backend refuses the token or cannot be reached
 */
async function fetchMissedNotifications(
  { api, getAuthToken },
  { subscriberId, sinceId, isStillWanted = () => true },
) {
  const authToken = await getAuthToken(subscriberId);
  if (!authToken || !isStillWanted()) return null;
  const { data: missedNotifications } = await api.notifications(
    subscriberId,
    sinceId,
    authToken,
  );
  return isStillWanted() ? { missedNotifications } : null;
}
