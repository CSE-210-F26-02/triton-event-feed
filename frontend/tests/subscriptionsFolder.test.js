/**
 * The subscriptions/ feature folder: the old module paths still re-export it (app.js
 * imports them), and the parts the split added (option checks, record helpers,
 * SubscriptionStore) behave. The store's behaviour is in subscriptions.test.js and the
 * controller's in subscriptionController.test.js.
 */
import { describe, expect, it, vi } from "vitest";
import fullFixture from "../../fixtures/event/valid/full.json";
import * as oldNotificationsModule from "../src/notifications.js";
import * as oldSubscriptionsModule from "../src/subscriptions.js";
import * as oldControllerModule from "../src/subscriptionController.js";
import { createNotifications } from "../src/subscriptions/liveNotifications.js";
import { backoffMs } from "../src/subscriptions/notificationClient.js";
import { mergeNotifications } from "../src/subscriptions/lastSeenNotifications.js";
import { createSubscriptionController } from "../src/subscriptions/subscriptionController.js";
import {
  SUBSCRIPTION_ERROR,
  SubscriptionError,
} from "../src/subscriptions/subscriptionErrors.js";
import {
  createdRecordKey,
  indexSubscriptionRecords,
  loadSubscriptionValidator,
  subscriptionRecordFor,
} from "../src/subscriptions/subscriptionRecords.js";
import {
  SubscriptionStore,
  createSubscriptions,
} from "../src/subscriptions/subscriptionStore.js";
import { validateSubscription } from "../src/lexicon/validateSubscription.js";
import { lexiconEventView } from "./helpers.js";

/** Before the full fixture's event (Dec 4, 2026) starts. */
const BEFORE_EVENT = new Date("2026-12-01T00:00:00Z");
/** After it ended. */
const AFTER_EVENT = new Date("2026-12-10T00:00:00Z");
const EVENT = lexiconEventView(fullFixture.record, {
  uri: "at://did:plc:host/app.communitymap.event/3aaa",
});

describe("the old module paths (kept for app.js)", () => {
  it("re-export the same functions", () => {
    expect(oldNotificationsModule.createNotifications).toBe(
      createNotifications,
    );
    expect(oldNotificationsModule.backoffMs).toBe(backoffMs);
    expect(oldNotificationsModule.mergeNotifications).toBe(mergeNotifications);
    expect(oldSubscriptionsModule.createSubscriptions).toBe(
      createSubscriptions,
    );
    expect(oldSubscriptionsModule.SubscriptionError).toBe(SubscriptionError);
    expect(oldSubscriptionsModule.SUBSCRIPTION_ERROR).toBe(SUBSCRIPTION_ERROR);
    expect(oldSubscriptionsModule.indexSubscriptionRecords).toBe(
      indexSubscriptionRecords,
    );
    expect(oldSubscriptionsModule.loadSubscriptionValidator).toBe(
      loadSubscriptionValidator,
    );
    expect(oldControllerModule.createSubscriptionController).toBe(
      createSubscriptionController,
    );
  });
});

describe("subscriptionRecords", () => {
  it("builds a valid record for an upcoming event", () => {
    const record = subscriptionRecordFor(
      EVENT,
      BEFORE_EVENT,
      validateSubscription,
    );
    expect(record.subject).toEqual({ uri: EVENT.uri, cid: EVENT.cid });
    expect(record.createdAt).toBe(BEFORE_EVENT.toISOString());
  });

  it.each([
    ["not an event", null, BEFORE_EVENT, SUBSCRIPTION_ERROR.invalidEvent],
    ["an ended event", EVENT, AFTER_EVENT, SUBSCRIPTION_ERROR.eventEnded],
  ])("refuses %s", (_name, event, now, code) => {
    expect(() =>
      subscriptionRecordFor(event, now, validateSubscription),
    ).toThrow(expect.objectContaining({ code }));
  });

  it("refuses a record that fails the schema, with its issues", () => {
    const issues = [{ path: "subject", message: "bad" }];
    const failingCheck = () => ({ ok: false, errors: issues });
    expect(() =>
      subscriptionRecordFor(EVENT, BEFORE_EVENT, failingCheck),
    ).toThrow(
      expect.objectContaining({
        code: SUBSCRIPTION_ERROR.invalidEvent,
        issues,
      }),
    );
  });

  it("reads the record key of a created record", () => {
    expect(
      createdRecordKey({
        uri: "at://did:plc:me/app.communitymap.subscription/3k1",
      }),
    ).toBe("3k1");
    expect(createdRecordKey({ uri: "garbage" })).toBeNull();
    expect(createdRecordKey(null)).toBeNull();
  });

  it("loads the schema check on demand", async () => {
    expect(await loadSubscriptionValidator()).toBe(validateSubscription);
  });
});

describe("SubscriptionStore", () => {
  it.each([
    [{}],
    [{ getRepo: () => null, onChange: "toast" }],
    [{ getRepo: () => null, now: new Date() }],
    [{ getRepo: () => null, loadValidator: null }],
  ])("refuses options that are not functions (%#)", (options) => {
    expect(() => createSubscriptions(options)).toThrow(TypeError);
  });

  it("refuses to subscribe while logged out", async () => {
    const store = new SubscriptionStore({ getRepo: () => null });
    await expect(store.subscribe(EVENT)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR.loginRequired,
    });
    await expect(store.unsubscribe(EVENT.uri)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR.loginRequired,
    });
  });

  it("gives controls that work without `this`", async () => {
    const onChange = vi.fn();
    const { load, has, clear } = createSubscriptions({
      getRepo: () => null,
      onChange,
    });
    await load();
    expect(has(EVENT.uri)).toBe(false);
    clear();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe("createSubscriptionController dependencies", () => {
  /** Every dependency, valid. */
  const completeDependencies = () => ({
    subscriptions: createSubscriptions({ getRepo: () => null }),
    isLoggedIn: () => false,
    requestLogin: vi.fn(),
    openEvent: vi.fn(),
    toast: vi.fn(),
  });

  it("accepts a complete set", () => {
    expect(() =>
      createSubscriptionController(completeDependencies()),
    ).not.toThrow();
  });

  it.each([
    "subscriptions",
    "isLoggedIn",
    "requestLogin",
    "openEvent",
    "toast",
  ])("refuses a missing %s", (dependencyName) => {
    const dependencies = completeDependencies();
    delete dependencies[dependencyName];
    expect(() => createSubscriptionController(dependencies)).toThrow(TypeError);
  });

  it("refuses no dependencies at all", () => {
    expect(() => createSubscriptionController()).toThrow(TypeError);
  });
});

describe("createNotifications options", () => {
  it("refuses an onNotification that is not a function", () => {
    expect(() =>
      createNotifications({
        api: {},
        getAuthToken: async () => null,
        onNotification: "toast",
      }),
    ).toThrow(TypeError);
  });
});
