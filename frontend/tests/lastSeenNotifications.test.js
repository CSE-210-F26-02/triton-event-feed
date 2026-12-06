/**
 * subscriptions/lastSeenNotifications.js: which notifications are new, and the newest
 * one seen per subscriber, kept under the same storage keys as before the split.
 */
import { describe, expect, it } from "vitest";
import { BROWSER_STORAGE_KEY_PREFIX } from "../src/browserStorageKeyPrefix.js";
import {
  LAST_SEEN_NOTIFICATION_KEY_PREFIX,
  createLastSeenNotificationStore,
  lastSeenNotificationKey,
  mergeNotifications,
} from "../src/subscriptions/lastSeenNotifications.js";
import { memoryStorage } from "./helpers.js";

const SUBSCRIBER_DID = "did:plc:me";

/** A storage whose every access throws (e.g. blocked site data). */
const throwingStorage = () => ({
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
});

describe("storage keys", () => {
  it("keeps the stored key strings of before the split", () => {
    expect(BROWSER_STORAGE_KEY_PREFIX).toBe("cm:");
    expect(LAST_SEEN_NOTIFICATION_KEY_PREFIX).toBe("cm:last-notification-id");
    expect(lastSeenNotificationKey(SUBSCRIBER_DID)).toBe(
      "cm:last-notification-id:did:plc:me",
    );
  });
});

describe("mergeNotifications", () => {
  it("keeps the id when nothing is new", () => {
    expect(mergeNotifications(null, [])).toEqual({ fresh: [], lastId: null });
    expect(mergeNotifications(9, [{ id: 3 }])).toEqual({
      fresh: [],
      lastId: 9,
    });
  });
});

describe("createLastSeenNotificationStore", () => {
  it("remembers an id per subscriber and reads it back as a number", () => {
    const storage = memoryStorage();
    const store = createLastSeenNotificationStore(storage);
    expect(store.read(SUBSCRIBER_DID)).toBeNull();
    expect(store.write(SUBSCRIBER_DID, 42)).toBe(true);
    expect(storage.getItem("cm:last-notification-id:did:plc:me")).toBe("42");
    expect(store.read(SUBSCRIBER_DID)).toBe(42);
    expect(store.read("did:plc:someone-else")).toBeNull();
  });

  it("forgets the id when given null", () => {
    const storage = memoryStorage();
    const store = createLastSeenNotificationStore(storage);
    store.write(SUBSCRIBER_DID, 7);
    store.write(SUBSCRIBER_DID, null);
    expect(storage.getItem(lastSeenNotificationKey(SUBSCRIBER_DID))).toBeNull();
  });

  it("reads garbage as no id", () => {
    const storage = memoryStorage();
    storage.setItem(lastSeenNotificationKey(SUBSCRIBER_DID), "not a number");
    expect(
      createLastSeenNotificationStore(storage).read(SUBSCRIBER_DID),
    ).toBeNull();
  });

  it.each([null, "", 42, undefined])(
    "refuses a subscriber id of %j",
    (subscriberId) => {
      const storage = memoryStorage();
      const store = createLastSeenNotificationStore(storage);
      expect(store.write(subscriberId, 5)).toBe(false);
      expect(store.read(subscriberId)).toBeNull();
      expect(storage.length).toBe(0);
    },
  );

  it("works without storage, or with storage that throws", () => {
    for (const storage of [null, throwingStorage()]) {
      const store = createLastSeenNotificationStore(storage);
      expect(store.write(SUBSCRIBER_DID, 5)).toBe(false);
      expect(store.read(SUBSCRIBER_DID)).toBeNull();
    }
  });
});
