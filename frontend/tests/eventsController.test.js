import { describe, expect, it, vi } from "vitest";
import {
  LOAD_EVENTS_FAILED_MESSAGE,
  OFFLINE_NO_EVENTS_MESSAGE,
  createEventsController,
} from "../src/eventsController.js";
import { EMPTY_FILTERS } from "../src/filters.js";
import { createStore } from "../src/store.js";

const eventAt = (key) => ({
  uri: `at://did:plc:host/app.communitymap.event/${key}`,
  name: `Event ${key}`,
});

/**
 * An API whose listEvents answers with the given pages, in order.
 * @param {{events: object[], cursor?: string|null}[]} pages - one entry per call
 * @returns {object} - the fake API
 */
function fakeApi(pages = [{ events: [], cursor: null }]) {
  const listEvents = vi.fn();
  for (const page of pages)
    listEvents.mockResolvedValueOnce({ data: page, stale: false });
  return {
    listEvents,
    tags: vi.fn().mockResolvedValue({ data: ["food"] }),
    groups: vi.fn().mockResolvedValue({ data: ["Triton Club"] }),
    getEvent: vi.fn(),
  };
}

/**
 * A controller wired to a real store and fake services.
 * @param {object} api - the fake API
 * @param {object} [state] - extra starting state
 * @returns {{controller: object, store: object, geo: object, toast: Function}} - parts
 */
function setup(api, state = {}) {
  const store = createStore({
    filters: { ...EMPTY_FILTERS },
    events: [],
    cursor: null,
    dateFilter: null,
    ...state,
  });
  const geo = { position: null, request: vi.fn(), clear: vi.fn() };
  const toast = vi.fn();
  const controller = createEventsController({ api, store, geo, toast });
  return { controller, store, geo, toast };
}

describe("eventsController.loadEvents", () => {
  it("replaces the list with the first page", async () => {
    const api = fakeApi([{ events: [eventAt(1)], cursor: "next" }]);
    const { controller, store } = setup(api);
    await controller.loadEvents();
    expect(store.get()).toMatchObject({
      events: [eventAt(1)],
      cursor: "next",
      loading: false,
    });
  });

  it("appends the next page without duplicates", async () => {
    const api = fakeApi([{ events: [eventAt(1), eventAt(2)], cursor: null }]);
    const { controller, store } = setup(api, {
      events: [eventAt(1)],
      cursor: "page2",
    });
    await controller.loadEvents({ append: true });
    expect(store.get().events).toEqual([eventAt(1), eventAt(2)]);
    expect(api.listEvents.mock.calls[0][0].cursor).toBe("page2");
  });

  it("follows every page while a date filter is on", async () => {
    const api = fakeApi([
      { events: [eventAt(1)], cursor: "a" },
      { events: [eventAt(2)], cursor: null },
    ]);
    const { controller, store } = setup(api, { dateFilter: { days: [] } });
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    expect(store.get().events).toEqual([eventAt(1), eventAt(2)]);
  });

  it("reports a repeated cursor as a load failure", async () => {
    const api = fakeApi([
      { events: [eventAt(1)], cursor: "same" },
      { events: [], cursor: "same" },
    ]);
    const { controller, store } = setup(api, { dateFilter: { days: [] } });
    await controller.loadEvents();
    expect(store.get().error).toBe(LOAD_EVENTS_FAILED_MESSAGE);
  });

  it("explains an offline failure differently", async () => {
    const api = fakeApi([]);
    api.listEvents.mockRejectedValue(
      Object.assign(new Error("x"), { offline: true }),
    );
    const { controller, store } = setup(api);
    await controller.loadEvents();
    expect(store.get()).toMatchObject({
      loading: false,
      error: OFFLINE_NO_EVENTS_MESSAGE,
    });
  });

  it("drops the result of an older, slower load", async () => {
    let finishSlowLoad;
    const api = fakeApi([]);
    api.listEvents
      .mockImplementationOnce(
        () => new Promise((resolve) => (finishSlowLoad = resolve)),
      )
      .mockResolvedValueOnce({ data: { events: [eventAt(2)] }, stale: false });
    const { controller, store } = setup(api);
    const slowLoad = controller.loadEvents();
    await controller.loadEvents();
    finishSlowLoad({ data: { events: [eventAt(1)] }, stale: false });
    await slowLoad;
    expect(store.get().events).toEqual([eventAt(2)]);
  });
});

describe("eventsController filters and facets", () => {
  it("loads tags and groups, and empties a failed one", async () => {
    const api = fakeApi();
    api.groups.mockRejectedValue(new Error("down"));
    const { controller, store } = setup(api);
    await controller.loadFacets();
    expect(store.get()).toMatchObject({ tags: ["food"], groups: [] });
  });

  it("reloads only for filters the server applies", async () => {
    const api = fakeApi([{ events: [] }, { events: [] }]);
    const { controller, store } = setup(api);
    await controller.changeFilters({ nearMe: false });
    expect(api.listEvents).not.toHaveBeenCalled();
    await controller.changeFilters({ tags: ["food"] });
    expect(store.get().filters.tags).toEqual(["food"]);
    expect(api.listEvents).toHaveBeenCalledOnce();
  });

  it("turns near me back off when the location is refused", async () => {
    const { controller, store, geo, toast } = setup(fakeApi());
    geo.request.mockRejectedValue(new Error("Location denied"));
    await controller.changeFilters({ nearMe: true });
    expect(store.get().filters.nearMe).toBe(false);
    expect(store.get().locating).toBe(false);
    expect(toast).toHaveBeenCalledWith("Location denied", { kind: "error" });
    expect(geo.clear).toHaveBeenCalled();
  });

  it("findEvent and removeEvent work on the listed events", () => {
    const { controller, store } = setup(fakeApi(), {
      events: [eventAt(1), eventAt(2)],
    });
    expect(controller.findEvent(eventAt(2).uri)).toEqual(eventAt(2));
    expect(controller.findEvent("at://missing")).toBeNull();
    controller.removeEvent(eventAt(1).uri);
    expect(store.get().events).toEqual([eventAt(2)]);
  });
});

describe("eventsController.applyNotification", () => {
  it("removes cancelled and expired events", async () => {
    for (const kind of ["deleted", "expired"]) {
      const { controller, store } = setup(fakeApi(), { events: [eventAt(1)] });
      await controller.applyNotification({ kind, eventUri: eventAt(1).uri });
      expect(store.get().events).toEqual([]);
    }
  });

  it("re-fetches an updated, listed event", async () => {
    const api = fakeApi();
    const renamed = { ...eventAt(1), name: "Renamed" };
    api.getEvent.mockResolvedValue({ data: renamed });
    const { controller, store } = setup(api, { events: [eventAt(1)] });
    await controller.applyNotification({
      kind: "updated",
      eventUri: eventAt(1).uri,
    });
    expect(store.get().events).toEqual([renamed]);
  });

  it("keeps the old copy when the re-fetch fails, and ignores unlisted events", async () => {
    const api = fakeApi();
    api.getEvent.mockRejectedValue(new Error("offline"));
    const { controller, store } = setup(api, { events: [eventAt(1)] });
    await controller.applyNotification({
      kind: "updated",
      eventUri: eventAt(1).uri,
    });
    expect(store.get().events).toEqual([eventAt(1)]);
    await controller.applyNotification({
      kind: "updated",
      eventUri: "at://unlisted",
    });
    expect(api.getEvent).toHaveBeenCalledOnce();
  });
});
