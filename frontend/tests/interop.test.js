/**
 * Interoperability of the two merged features:
 *   - #8 "publish an event to the host's PDS": the compose form writes the event into
 *     the host's own AT Protocol account and the app shows it at once as a "pending"
 *     event, before the AppView (our backend) has indexed it;
 *   - #19 "subscribe / unsubscribe": a subscription is a record saved in the user's own
 *     account that points at one exact version of an event (a strongRef: uri + cid);
 * and the detail pane (#14) that shows both.
 *
 * Everything runs against the real app-password login (src/login/appPasswordLogin.js)
 * talking to the in-browser fake PDS (src/stubs/mockPds.js), so no network is used.
 */
import { describe, expect, it, vi } from "vitest";
import { recordWriterFor } from "../src/records/accountWriter.js";
import { AppPasswordLogin } from "../src/login/appPasswordLogin.js";
import fullFixture from "../../fixtures/event/valid/full.json";
import { SUBSCRIPTION_NSID } from "../src/lexicon/subscriptionSchema.js";
import { createMockPdsFetch } from "../src/stubs/mockPds.js";
import { SUBSCRIPTION_ERROR } from "../src/subscriptions/subscriptionErrors.js";
import { createSubscriptions } from "../src/subscriptions/subscriptionStore.js";
import {
  PENDING_EVENT_NOTICE,
  renderDetail,
} from "../src/views/detail/detailArticle.js";
import { SUBSCRIBE_LABEL } from "../src/views/subscribeButton.js";
import { memoryStorage, testMockConfig } from "./helpers.js";

const { keepPending, pendingEventView } =
  await import("../src/events/eventList.js");

/** Fake token prefixes, from the shared test env (frontend/.env in the app). */
const TOKENS = (await testMockConfig()).tokenPrefixes;

/** Before the full fixture's event (Dec 4, 2026) starts. */
const BEFORE_EVENT = new Date("2026-12-01T00:00:00Z");

/** The event record a host types into the compose form (the shared valid fixture). */
const EVENT_RECORD = fullFixture.record;

/**
 * A real AppPasswordLogin, logged in as `handle`, over one shared fake PDS.
 * @param {string} handle the account to log in as
 * @param {Storage} pdsStorage where the fake PDS keeps every account's records
 * @returns {Promise<AppPasswordLogin>}
 */
async function loggedInWriter(handle, pdsStorage) {
  const writer = new AppPasswordLogin({
    plcBase: "https://plc.directory",
    resolverBases: ["https://public.api.bsky.app"],
    fetchImpl: createMockPdsFetch({ tokens: TOKENS, storage: pdsStorage }),
    storage: memoryStorage(),
  });
  await writer.login({ handle, password: "app-password" });
  return writer;
}

/**
 * Publish the fixture event as `host` and build the pending EventView the app shows.
 * @param {AppPasswordLogin} host the host's writer
 * @returns {Promise<object>} the pending EventView
 */
async function publishPendingEvent(host) {
  const written = await recordWriterFor(host).createEvent(EVENT_RECORD);
  return pendingEventView(
    { ...written, record: EVENT_RECORD, isNew: true },
    host,
    BEFORE_EVENT.getTime(),
  );
}

/**
 * A subscription store for `writer`'s account.
 * @param {AppPasswordLogin} writer the subscriber's writer
 * @returns {ReturnType<typeof createSubscriptions>}
 */
const subscriptionsFor = (writer) =>
  createSubscriptions({
    getRepo: () => recordWriterFor(writer),
    onChange: vi.fn(),
    now: () => BEFORE_EVENT,
  });

describe("publishing (#8) × subscriptions (#19)", () => {
  it("a just-posted event can be subscribed to before the AppView indexes it", async () => {
    const pdsStorage = memoryStorage();
    const host = await loggedInWriter("host.test", pdsStorage);
    const pendingEvent = await publishPendingEvent(host);
    expect(pendingEvent.pending).toBe(true);
    expect(pendingEvent.uri).toMatch(
      /^at:\/\/did:plc:mock-host-test\/app\.communitymap\.event\//,
    );

    const attendee = await loggedInWriter("attendee.test", pdsStorage);
    const subscriptions = subscriptionsFor(attendee);
    await expect(subscriptions.subscribe(pendingEvent)).resolves.toBe(true);

    // The subscription record points at the exact version the host just wrote.
    const [savedSubscription] =
      await recordWriterFor(attendee).listSubscriptions();
    expect(savedSubscription.value).toMatchObject({
      $type: SUBSCRIPTION_NSID,
      subject: { uri: pendingEvent.uri, cid: pendingEvent.cid },
    });
    expect(subscriptions.has(pendingEvent.uri)).toBe(true);
  });

  it("the host can subscribe to their own just-posted event", async () => {
    const host = await loggedInWriter("host.test", memoryStorage());
    const pendingEvent = await publishPendingEvent(host);
    const subscriptions = subscriptionsFor(host);
    await subscriptions.subscribe(pendingEvent);
    await subscriptions.load(); // as after a page reload
    expect(subscriptions.has(pendingEvent.uri)).toBe(true);
  });

  it("a pending event without a version fingerprint (cid) is refused, not half-saved", async () => {
    const pdsStorage = memoryStorage();
    const host = await loggedInWriter("host.test", pdsStorage);
    const withoutCid = { ...(await publishPendingEvent(host)), cid: null };
    const attendee = await loggedInWriter("attendee.test", pdsStorage);
    const subscriptions = subscriptionsFor(attendee);
    await expect(subscriptions.subscribe(withoutCid)).rejects.toMatchObject({
      code: SUBSCRIPTION_ERROR.invalidEvent,
    });
    expect(await recordWriterFor(attendee).listSubscriptions()).toEqual([]);
  });

  it("a subscription survives the reload that replaces the pending copy with the indexed one", async () => {
    const pdsStorage = memoryStorage();
    const host = await loggedInWriter("host.test", pdsStorage);
    const pendingEvent = await publishPendingEvent(host);
    const subscriptions = subscriptionsFor(
      await loggedInWriter("attendee.test", pdsStorage),
    );
    await subscriptions.subscribe(pendingEvent);

    const indexedCopy = { ...pendingEvent, pending: false };
    const [shownEvent] = keepPending(
      [indexedCopy],
      [pendingEvent],
      BEFORE_EVENT.getTime(),
    );
    expect(shownEvent).toBe(indexedCopy);
    expect(subscriptions.has(shownEvent.uri)).toBe(true);
  });
});

describe("publishing (#8) × detail pane (#14) × subscriptions (#19)", () => {
  it("the detail pane of a just-posted event offers Subscribe and explains the delay", async () => {
    const host = await loggedInWriter("host.test", memoryStorage());
    const pendingEvent = await publishPendingEvent(host);
    const detail = renderDetail(pendingEvent, {
      now: BEFORE_EVENT,
      onToggleSubscribe: vi.fn(),
    });
    expect(detail.textContent).toContain(PENDING_EVENT_NOTICE);
    const subscribeButton = [...detail.querySelectorAll("button")].find(
      (button) => button.textContent === SUBSCRIBE_LABEL,
    );
    expect(subscribeButton).toBeDefined();
  });

  it("an indexed event shows no pending notice", () => {
    const detail = renderDetail(
      { ...EVENT_RECORD, uri: "at://did:plc:host/app.communitymap.event/3k" },
      { now: BEFORE_EVENT },
    );
    expect(detail.textContent).not.toContain(PENDING_EVENT_NOTICE);
  });
});
