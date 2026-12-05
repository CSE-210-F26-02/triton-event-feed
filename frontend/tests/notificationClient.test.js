/**
 * subscriptions/notificationClient.js: the live stream's state machine (idle →
 * connecting → open → waiting-to-reconnect), driven with fake requests, storage and
 * EventSource. The end-to-end behaviour through createNotifications is in
 * liveNotifications.test.js.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_CONNECTION_STATE,
  NotificationStreamClient,
} from "../src/subscriptions/notificationClient.js";
import { createLastSeenNotificationStore } from "../src/subscriptions/lastSeenNotifications.js";
import { memoryStorage } from "./helpers.js";

const SUBSCRIBER_DID = "did:plc:me";
const OTHER_SUBSCRIBER_DID = "did:plc:other";
const RECONNECT_DELAY_MS = 10;

/** A fake EventSource that records every instance. */
class FakeEventSource {
  static instances = [];
  /**
   * Open a fake stream.
   * @param {string} url - the stream URL
   */
  constructor(url) {
    this.url = url;
    this.closed = false;
    FakeEventSource.instances.push(this);
  }
  /**
   * Close it.
   * @returns {void}
   */
  close() {
    this.closed = true;
  }
}

/**
 * A client with fakes.
 * @param {{buyStreamTicket?: Function, EventSourceImplementation?: Function|null}}
 *   [options] - replace a fake
 * @returns {object} - the client and its fakes
 */
function setup({
  buyStreamTicket = vi.fn(async () => "ticket"),
  EventSourceImplementation = FakeEventSource,
} = {}) {
  FakeEventSource.instances = [];
  const requests = {
    buyStreamTicket,
    fetchMissedNotifications: vi.fn(async () => ({
      missedNotifications: [],
    })),
    streamUrl: (subscriberId, ticket) => `/stream/${subscriberId}/${ticket}`,
  };
  const storage = memoryStorage();
  const deliver = vi.fn();
  const client = new NotificationStreamClient({
    requests,
    lastSeenStore: createLastSeenNotificationStore(storage),
    EventSourceImplementation,
    deliver,
    baseDelayMs: RECONNECT_DELAY_MS,
  });
  return { client, requests, storage, deliver };
}

const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

describe("NotificationStreamClient states", () => {
  afterEach(() => vi.useRealTimers());

  it("idle → connecting → open, and back to idle when watching nobody", async () => {
    let finishTicket;
    const { client } = setup({
      buyStreamTicket: () =>
        new Promise((resolveTicket) => (finishTicket = resolveTicket)),
    });
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
    client.watch(SUBSCRIBER_DID);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.connecting);
    finishTicket("ticket");
    await flush();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
    expect(FakeEventSource.instances[0].url).toBe(
      `/stream/${SUBSCRIBER_DID}/ticket`,
    );
    client.watch(null);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
    expect(FakeEventSource.instances[0].closed).toBe(true);
  });

  it("open → waiting-to-reconnect when the stream fails, then open again", async () => {
    vi.useFakeTimers();
    const { client } = setup();
    client.watch(SUBSCRIBER_DID);
    await vi.advanceTimersByTimeAsync(0);
    FakeEventSource.instances[0].onerror();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.waitingToReconnect);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it("waits longer after each failed ticket, and forgets failures once open", async () => {
    vi.useFakeTimers();
    const buyStreamTicket = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("ticket");
    const { client } = setup({ buyStreamTicket });
    client.watch(SUBSCRIBER_DID);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(buyStreamTicket).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS); // 2nd wait is twice as long
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.waitingToReconnect);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
    FakeEventSource.instances[0].onopen();
    FakeEventSource.instances[0].onerror();
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS); // back to the first delay
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
  });

  it("stays idle without a ticket (logged out)", async () => {
    const { client } = setup({ buyStreamTicket: vi.fn(async () => null) });
    client.watch(SUBSCRIBER_DID);
    await flush();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("does not retry a failed ticket for nobody", async () => {
    let failTicket;
    const { client } = setup({
      buyStreamTicket: () =>
        new Promise((_resolve, rejectTicket) => (failTicket = rejectTicket)),
    });
    client.watch(SUBSCRIBER_DID);
    client.watch(null);
    failTicket(new Error("offline"));
    await flush();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
  });

  it("connects for the new account when the watched account changed while a ticket was bought", async () => {
    const pendingTickets = [];
    const buyStreamTicket = vi.fn(
      (subscriberId) =>
        new Promise((resolveTicket) =>
          pendingTickets.push({ subscriberId, resolveTicket }),
        ),
    );
    const { client } = setup({ buyStreamTicket });
    client.watch(SUBSCRIBER_DID);
    client.watch(OTHER_SUBSCRIBER_DID);
    pendingTickets[0].resolveTicket("ticket-for-the-old-account");
    await flush();
    expect(buyStreamTicket).toHaveBeenLastCalledWith(OTHER_SUBSCRIBER_DID);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.connecting);
    pendingTickets[1].resolveTicket("ticket");
    await flush();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
    expect(FakeEventSource.instances.map((stream) => stream.url)).toEqual([
      `/stream/${OTHER_SUBSCRIBER_DID}/ticket`,
    ]);
  });

  it("connects for the new account at once when the old account's ticket failed", async () => {
    let failFirstTicket;
    const buyStreamTicket = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise(
            (_resolve, rejectTicket) => (failFirstTicket = rejectTicket),
          ),
      )
      .mockResolvedValue("ticket");
    const { client } = setup({ buyStreamTicket });
    client.watch(SUBSCRIBER_DID);
    client.watch(OTHER_SUBSCRIBER_DID);
    failFirstTicket(new Error("offline"));
    await flush();
    expect(buyStreamTicket).toHaveBeenLastCalledWith(OTHER_SUBSCRIBER_DID);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
  });

  it("disconnect cancels a pending reconnect; reconnectNow connects at once", async () => {
    vi.useFakeTimers();
    const { client, requests } = setup();
    client.watch(SUBSCRIBER_DID);
    await vi.advanceTimersByTimeAsync(0);
    FakeEventSource.instances[0].onerror();
    client.disconnect();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS * 10);
    expect(requests.buyStreamTicket).toHaveBeenCalledOnce();
    client.reconnectNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.open);
    expect(client.subscriberId).toBe(SUBSCRIBER_DID);
  });

  it("never connects without EventSource support", async () => {
    const { client, requests } = setup({ EventSourceImplementation: null });
    client.watch(SUBSCRIBER_DID);
    await flush();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
    expect(requests.buyStreamTicket).not.toHaveBeenCalled();
  });

  it("ignores events from a stream it already closed", async () => {
    const { client, deliver } = setup();
    client.watch(SUBSCRIBER_DID);
    await flush();
    const closedStream = FakeEventSource.instances[0];
    client.disconnect();
    closedStream.onmessage({ data: JSON.stringify({ id: 1, message: "m" }) });
    closedStream.onerror();
    closedStream.onopen();
    expect(deliver).not.toHaveBeenCalled();
    expect(client.state).toBe(NOTIFICATION_CONNECTION_STATE.idle);
  });
});

describe("NotificationStreamClient delivery", () => {
  it("remembers the last seen id per subscriber across clients", async () => {
    const { client, storage, deliver } = setup();
    client.watch(SUBSCRIBER_DID);
    await flush();
    FakeEventSource.instances[0].onmessage({
      data: JSON.stringify({ id: 5, message: "m5" }),
    });
    expect(deliver).toHaveBeenCalledWith({ id: 5, message: "m5" });
    // After a reload: a new client for the same browser storage.
    const fetchMissedNotifications = vi.fn(async () => null);
    const nextClient = new NotificationStreamClient({
      requests: { buyStreamTicket: async () => null, fetchMissedNotifications },
      lastSeenStore: createLastSeenNotificationStore(storage),
      deliver: vi.fn(),
    });
    nextClient.watch(SUBSCRIBER_DID);
    await nextClient.catchUp();
    expect(fetchMissedNotifications).toHaveBeenCalledWith(
      SUBSCRIBER_DID,
      5,
      expect.any(Function),
    );
  });

  it("asks for what was missed since the last seen id", async () => {
    const { client, requests } = setup();
    client.watch(SUBSCRIBER_DID);
    await flush();
    FakeEventSource.instances[0].onmessage({
      data: JSON.stringify({ id: 8, message: "m8" }),
    });
    await client.catchUp();
    expect(requests.fetchMissedNotifications).toHaveBeenLastCalledWith(
      SUBSCRIBER_DID,
      8,
      expect.any(Function),
    );
    expect(requests.fetchMissedNotifications.mock.lastCall[2]()).toBe(true);
    client.watch("did:plc:other");
    expect(requests.fetchMissedNotifications.mock.lastCall[2]()).toBe(false);
  });

  it("records 0 as the baseline of an account without notifications", async () => {
    const { client, storage } = setup();
    client.watch(SUBSCRIBER_DID);
    await client.catchUp();
    expect(storage.getItem(`cm:last-notification-id:${SUBSCRIBER_DID}`)).toBe(
      "0",
    );
  });

  it("catches up on nothing while watching nobody", async () => {
    const { client, requests } = setup();
    await client.catchUp();
    expect(requests.fetchMissedNotifications).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ requests: { buyStreamTicket: () => null } }],
    [
      {
        requests: { buyStreamTicket: () => null },
        lastSeenStore: { read: () => null },
      },
    ],
    [
      {
        requests: { buyStreamTicket: () => null },
        lastSeenStore: { read: () => null },
        deliver: () => {},
        baseDelayMs: -1,
      },
    ],
  ])("refuses incomplete options (%#)", (options) => {
    expect(() => new NotificationStreamClient(options)).toThrow(TypeError);
  });
});
