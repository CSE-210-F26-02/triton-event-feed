/**
 * src/appConnections.js: what each module does when a signal fires, driven with a fake
 * app and real signals. The whole app reacting to them is in app.test.js.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVENT_DELETED_MESSAGE,
  EVENT_POSTED_MESSAGE,
  EVENT_SAVED_MESSAGE,
  INDEXER_RECONCILE_DELAY_MS,
  connectSignals,
  groupCreatedMessage,
  handleConnectivityChange,
  showCreatedGroup,
  showSavedEvent,
} from "../src/appConnections.js";
import { createAppSignals } from "../src/appServices.js";
import { createInitialAppState } from "../src/appState.js";
import { createStore } from "../src/store.js";

const OPEN_EVENT_URI = "at://did:plc:host/app.communitymap.event/3open";
const OTHER_EVENT_URI = "at://did:plc:host/app.communitymap.event/3other";
const GROUP_URI = "at://did:plc:host/app.communitymap.group/3group";

/**
 * A fake app as buildApp returns it, with real signals and a real store.
 * @param {{currentUri?: string|null}} [options] - the event the detail pane shows
 * @returns {{app: object, eventTarget: EventTarget}} - the app, and where "online" fires
 */
function fakeApp({ currentUri = OPEN_EVENT_URI } = {}) {
  const app = {
    services: {
      signals: createAppSignals(),
      store: createStore(createInitialAppState()),
      toast: vi.fn(),
      router: { home: vi.fn(), openEvent: vi.fn(), openGroup: vi.fn() },
      writers: { current: () => ({ did: "did:plc:host" }) },
      events: {
        applyNotification: vi.fn(async () => {}),
        removeEvent: vi.fn(),
        loadEvents: vi.fn(async () => {}),
        loadFacets: vi.fn(async () => {}),
        findEvent: () => null,
      },
    },
    subscriptionServices: {
      subscriptions: { clear: vi.fn() },
      subscribing: { reload: vi.fn(async () => {}) },
      notifications: { reconnectNow: vi.fn() },
    },
    detail: { currentUri, open: vi.fn(async () => {}) },
    groupPage: {
      currentUri: GROUP_URI,
      open: vi.fn(async () => {}),
      rememberCreatedGroup: vi.fn(),
    },
    header: { render: vi.fn() },
    render: vi.fn(),
  };
  const eventTarget = new EventTarget();
  connectSignals(app, { eventTarget });
  return { app, eventTarget };
}

afterEach(() => vi.useRealTimers());

describe("the session signal", () => {
  it("after a login: redraws and reloads the subscriptions", async () => {
    const { app } = fakeApp();
    await app.services.signals.session.emit({ loggedIn: true });
    expect(app.subscriptionServices.subscriptions.clear).not.toHaveBeenCalled();
    expect(app.header.render).toHaveBeenCalledOnce();
    expect(app.render).toHaveBeenCalledOnce();
    expect(app.subscriptionServices.subscribing.reload).toHaveBeenCalledOnce();
  });

  it("after a logout: clears the subscriptions and redraws", async () => {
    const { app } = fakeApp();
    await app.services.signals.session.emit({ loggedIn: false });
    expect(app.subscriptionServices.subscriptions.clear).toHaveBeenCalledOnce();
    expect(app.header.render).toHaveBeenCalledOnce();
    expect(app.render).toHaveBeenCalledOnce();
    expect(app.subscriptionServices.subscribing.reload).not.toHaveBeenCalled();
  });
});

describe("the notificationReceived signal", () => {
  it("updates the listed event and refreshes the detail pane showing it", async () => {
    const { app } = fakeApp();
    const notification = { id: 1, eventUri: OPEN_EVENT_URI };
    await app.services.signals.notificationReceived.emit(notification);
    expect(app.services.events.applyNotification).toHaveBeenCalledWith(
      notification,
    );
    expect(app.detail.open).toHaveBeenCalledWith(OPEN_EVENT_URI);
  });

  it("leaves the detail pane alone when it shows another event", async () => {
    const { app } = fakeApp();
    await app.services.signals.notificationReceived.emit({
      id: 2,
      eventUri: OTHER_EVENT_URI,
    });
    expect(app.services.events.applyNotification).toHaveBeenCalledOnce();
    expect(app.detail.open).not.toHaveBeenCalled();
  });
});

describe("the eventDeleted signal", () => {
  it("removes the event and leaves its open detail pane", async () => {
    const { app } = fakeApp();
    await app.services.signals.eventDeleted.emit(OPEN_EVENT_URI);
    expect(app.services.toast).toHaveBeenCalledWith(EVENT_DELETED_MESSAGE);
    expect(app.services.events.removeEvent).toHaveBeenCalledWith(
      OPEN_EVENT_URI,
    );
    expect(app.services.router.home).toHaveBeenCalledOnce();
  });

  it("stays on the page when another event was deleted", async () => {
    const { app } = fakeApp();
    await app.services.signals.eventDeleted.emit(OTHER_EVENT_URI);
    expect(app.services.events.removeEvent).toHaveBeenCalledWith(
      OTHER_EVENT_URI,
    );
    expect(app.services.router.home).not.toHaveBeenCalled();
  });
});

describe("the eventSaved signal (showSavedEvent)", () => {
  const savedEvent = (isNew) => ({
    uri: OTHER_EVENT_URI,
    cid: "bafyrei-saved",
    record: {
      name: "Jam",
      startsAt: "2026-12-10T18:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    isNew,
  });

  it("lists and opens a new event at once, then reloads once it is indexed", async () => {
    vi.useFakeTimers();
    const { app } = fakeApp();
    await app.services.signals.eventSaved.emit(savedEvent(true));
    expect(app.services.toast).toHaveBeenCalledWith(EVENT_POSTED_MESSAGE);
    expect(app.services.store.get().events.map((event) => event.uri)).toEqual([
      OTHER_EVENT_URI,
    ]);
    expect(app.services.router.openEvent).toHaveBeenCalledWith(OTHER_EVENT_URI);
    expect(app.services.events.loadEvents).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(INDEXER_RECONCILE_DELAY_MS);
    expect(app.services.events.loadEvents).toHaveBeenCalledOnce();
    expect(app.services.events.loadFacets).toHaveBeenCalledOnce();
    expect(app.detail.open).toHaveBeenCalledWith(OPEN_EVENT_URI);
  });

  it("says Event saved after an edit, and skips the pane refresh when it is closed", async () => {
    vi.useFakeTimers();
    const { app } = fakeApp({ currentUri: null });
    showSavedEvent(savedEvent(false), app);
    expect(app.services.toast).toHaveBeenCalledWith(EVENT_SAVED_MESSAGE);
    await vi.advanceTimersByTimeAsync(INDEXER_RECONCILE_DELAY_MS);
    expect(app.services.events.loadEvents).toHaveBeenCalledOnce();
    expect(app.detail.open).not.toHaveBeenCalled();
  });
});

describe("the groupCreated signal (showCreatedGroup, #17)", () => {
  const createdGroup = Object.freeze({
    uri: GROUP_URI,
    cid: "bafyrei-group",
    record: { name: "UCSD Hiking Club", createdAt: "2026-12-01T00:00:00.000Z" },
  });

  it("opens the new group at once, then reloads it and the filters once indexed", async () => {
    vi.useFakeTimers();
    const { app } = fakeApp();
    await app.services.signals.groupCreated.emit(createdGroup);
    expect(app.groupPage.rememberCreatedGroup).toHaveBeenCalledWith(
      expect.objectContaining({ uri: GROUP_URI, name: "UCSD Hiking Club" }),
    );
    expect(app.services.toast).toHaveBeenCalledWith(
      "Created group “UCSD Hiking Club”.",
    );
    expect(app.services.router.openGroup).toHaveBeenCalledWith(GROUP_URI);
    expect(app.services.events.loadFacets).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(INDEXER_RECONCILE_DELAY_MS);
    expect(app.services.events.loadFacets).toHaveBeenCalledOnce();
    expect(app.groupPage.open).toHaveBeenCalledWith(GROUP_URI);
  });

  it("skips the page refresh once the user left, and the copy without a writer", async () => {
    vi.useFakeTimers();
    const { app } = fakeApp();
    app.groupPage.currentUri = null;
    app.services.writers.current = () => null;
    showCreatedGroup(createdGroup, app);
    await vi.advanceTimersByTimeAsync(INDEXER_RECONCILE_DELAY_MS);
    expect(app.groupPage.rememberCreatedGroup).not.toHaveBeenCalled();
    expect(app.groupPage.open).not.toHaveBeenCalled();
  });

  it("names the group in its toast", () => {
    expect(groupCreatedMessage("Hikers")).toBe("Created group “Hikers”.");
  });
});

describe("state changes and the browser coming back online", () => {
  it("redraws on every state change", () => {
    const { app } = fakeApp();
    app.services.store.set({ loading: true });
    expect(app.render).toHaveBeenCalledOnce();
  });

  it("reloads events that failed or were a saved copy, and reconnects notifications", () => {
    for (const statePatch of [{ stale: true }, { error: "Offline" }]) {
      const { app, eventTarget } = fakeApp();
      app.services.store.set(statePatch);
      eventTarget.dispatchEvent(new Event("online"));
      expect(app.services.events.loadEvents).toHaveBeenCalledOnce();
      expect(
        app.subscriptionServices.notifications.reconnectNow,
      ).toHaveBeenCalledOnce();
    }
  });

  it("only reconnects notifications when the events shown are fresh", () => {
    const { app, eventTarget } = fakeApp({ currentUri: null });
    eventTarget.dispatchEvent(new Event("online"));
    expect(app.services.events.loadEvents).not.toHaveBeenCalled();
    expect(app.detail.open).not.toHaveBeenCalled();
    expect(
      app.subscriptionServices.notifications.reconnectNow,
    ).toHaveBeenCalledOnce();
  });
});

describe("going offline and back online (#30)", () => {
  it("records going offline in the state, which redraws the page", () => {
    const { app, eventTarget } = fakeApp();
    eventTarget.dispatchEvent(new Event("offline"));
    expect(app.services.store.get().online).toBe(false);
    expect(app.render).toHaveBeenCalledOnce();
    expect(
      app.subscriptionServices.notifications.reconnectNow,
    ).not.toHaveBeenCalled();
  });

  it("records coming back online, and fetches the open event afresh", () => {
    const { app, eventTarget } = fakeApp();
    eventTarget.dispatchEvent(new Event("offline"));
    eventTarget.dispatchEvent(new Event("online"));
    expect(app.services.store.get().online).toBe(true);
    expect(app.detail.open).toHaveBeenCalledWith(OPEN_EVENT_URI);
  });

  it("handleConnectivityChange catches up only when back online", () => {
    const { app } = fakeApp();
    handleConnectivityChange(app, false);
    expect(app.detail.open).not.toHaveBeenCalled();
    handleConnectivityChange(app, true);
    expect(app.detail.open).toHaveBeenCalledOnce();
  });
});
