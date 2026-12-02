/**
 * subscriptions/notificationRequests.js: the notification client's backend requests,
 * each proven with a service auth token for the subscriber.
 */
import { describe, expect, it, vi } from "vitest";
import { createNotificationRequests } from "../src/subscriptions/notificationRequests.js";

const SUBSCRIBER_DID = "did:plc:me";

/**
 * Requests over a fake AppView client and token source.
 * @param {{token?: string|null, ticketReply?: object}} [options] - what they answer
 * @returns {object} - the requests and the fakes
 */
function setup({ token = "token", ticketReply = { ticket: "ticket-1" } } = {}) {
  const api = {
    notifications: vi.fn(async () => ({ data: [{ id: 1 }] })),
    notificationStreamTicket: vi.fn(async () => ticketReply),
    notificationStreamUrl: vi.fn(
      (subscriberId, ticket) => `/stream?${subscriberId}&${ticket}`,
    ),
  };
  const getAuthToken = vi.fn(async () => token);
  const requests = createNotificationRequests({ api, getAuthToken });
  return { requests, api, getAuthToken };
}

describe("createNotificationRequests", () => {
  it("needs a token source and the api client", () => {
    expect(() => createNotificationRequests()).toThrow("getAuthToken");
    expect(() =>
      createNotificationRequests({ getAuthToken: async () => "token" }),
    ).toThrow("api client");
  });

  it("buys a stream ticket with the subscriber's token", async () => {
    const { requests, api, getAuthToken } = setup();
    expect(await requests.buyStreamTicket(SUBSCRIBER_DID)).toBe("ticket-1");
    expect(getAuthToken).toHaveBeenCalledWith(SUBSCRIBER_DID);
    expect(api.notificationStreamTicket).toHaveBeenCalledWith(
      SUBSCRIBER_DID,
      "token",
    );
    expect(requests.streamUrl(SUBSCRIBER_DID, "ticket-1")).toBe(
      `/stream?${SUBSCRIBER_DID}&ticket-1`,
    );
  });

  it("buys nothing without a token", async () => {
    const { requests, api } = setup({ token: null });
    expect(await requests.buyStreamTicket(SUBSCRIBER_DID)).toBeNull();
    expect(api.notificationStreamTicket).not.toHaveBeenCalled();
  });

  it.each([{}, { ticket: "" }, { ticket: 7 }, null])(
    "gives no ticket for a reply of %j",
    async (ticketReply) => {
      const { requests } = setup({ ticketReply });
      expect(await requests.buyStreamTicket(SUBSCRIBER_DID)).toBeNull();
    },
  );

  it("fetches missed notifications after an id, with the token", async () => {
    const { requests, api } = setup();
    expect(await requests.fetchMissedNotifications(SUBSCRIBER_DID, 4)).toEqual({
      missedNotifications: [{ id: 1 }],
    });
    expect(api.notifications).toHaveBeenCalledWith(SUBSCRIBER_DID, 4, "token");
  });

  it("fetches nothing without a token", async () => {
    const { requests, api } = setup({ token: "" });
    expect(
      await requests.fetchMissedNotifications(SUBSCRIBER_DID, null),
    ).toBeNull();
    expect(api.notifications).not.toHaveBeenCalled();
  });

  it("drops the answer once it is no longer wanted, before or after the fetch", async () => {
    const { requests, api } = setup();
    const neverWanted = () => false;
    expect(
      await requests.fetchMissedNotifications(SUBSCRIBER_DID, 1, neverWanted),
    ).toBeNull();
    expect(api.notifications).not.toHaveBeenCalled();
    let checks = 0;
    const wantedOnlyAtFirst = () => ++checks === 1;
    expect(
      await requests.fetchMissedNotifications(
        SUBSCRIBER_DID,
        1,
        wantedOnlyAtFirst,
      ),
    ).toBeNull();
    expect(api.notifications).toHaveBeenCalledOnce();
  });

  it("passes refusals on to the caller", async () => {
    const { requests, api } = setup();
    api.notificationStreamTicket.mockRejectedValue(new Error("401"));
    await expect(requests.buyStreamTicket(SUBSCRIBER_DID)).rejects.toThrow(
      "401",
    );
  });
});
