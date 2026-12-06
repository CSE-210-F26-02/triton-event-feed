import { describe, expect, it, vi } from "vitest";
import {
  LOAD_EVENTS_FAILED_MESSAGE,
  OFFLINE_NO_EVENTS_MESSAGE,
  createEventsController,
} from "../src/events/eventsController.js";
import { EMPTY_FILTERS } from "../src/events/eventQuery.js";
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
 * @param {() => Date} [now] - the controller's clock (the real one by default)
 * @returns {{controller: object, store: object, geo: object, toast: Function}} - parts
 */
function setup(api, state = {}, now = undefined) {
  const store = createStore({
    filters: { ...EMPTY_FILTERS },
    events: [],
    cursor: null,
    dateFilter: null,
    savedListIncomplete: false,
    ...state,
  });
  const geo = { position: null, request: vi.fn(), clear: vi.fn() };
  const toast = vi.fn();
  const controller = createEventsController({ api, store, geo, toast, now });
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

describe("eventsController date filter range", () => {
  const twoDays = { mode: "multiple", dates: ["2026-11-21", "2026-11-23"] };

  it("asks the server only for the selection's time range, on every page", async () => {
    const api = fakeApi([
      { events: [eventAt(1)], cursor: "a" },
      { events: [eventAt(2)], cursor: null },
    ]);
    const beforeTheDays = () => new Date("2026-11-20T12:00:00-08:00");
    const { controller } = setup(api, { dateFilter: twoDays }, beforeTheDays);
    await controller.loadEvents();
    for (const [params] of api.listEvents.mock.calls)
      expect(params).toMatchObject({
        after: "2026-11-21T08:00:00.000Z",
        before: "2026-11-24T08:00:00.000Z",
      });
    expect(api.listEvents.mock.calls[1][0].cursor).toBe("a");
  });

  it("leaves the ended-event cutoff to the server once the first day has begun", async () => {
    const api = fakeApi();
    const duringTheDays = () => new Date("2026-11-22T12:00:00-08:00");
    const { controller } = setup(api, { dateFilter: twoDays }, duringTheDays);
    await controller.loadEvents();
    const [params] = api.listEvents.mock.calls[0];
    expect(params).not.toHaveProperty("after");
    expect(params.before).toBe("2026-11-24T08:00:00.000Z");
  });

  it("sends no time range without a date filter", async () => {
    const api = fakeApi();
    const { controller } = setup(api);
    await controller.loadEvents();
    const [params] = api.listEvents.mock.calls[0];
    expect(params).not.toHaveProperty("after");
    expect(params).not.toHaveProperty("before");
  });

  it("still shows only the selected days' events", async () => {
    const onTheDay = {
      ...eventAt(1),
      startsAt: "2026-11-21T10:00:00-08:00",
      endsAt: "2026-11-21T11:00:00-08:00",
    };
    const inBetween = {
      ...eventAt(2),
      startsAt: "2026-11-22T10:00:00-08:00",
      endsAt: "2026-11-22T11:00:00-08:00",
    };
    const api = fakeApi([{ events: [onTheDay, inBetween], cursor: null }]);
    const { controller } = setup(api, { dateFilter: twoDays });
    await controller.loadEvents();
    expect(controller.visibleEvents()).toEqual([onTheDay]);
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

describe("eventsController offline fallback for a date filter", () => {
  const twoDays = { mode: "multiple", dates: ["2026-11-21", "2026-11-23"] };
  const beforeTheDays = () => new Date("2026-11-20T12:00:00-08:00");
  const SAVED_AT = 1_763_600_000_000;
  const onTheDay = {
    ...eventAt(1),
    startsAt: "2026-11-21T10:00:00-08:00",
    endsAt: "2026-11-21T11:00:00-08:00",
  };
  const inBetween = {
    ...eventAt(2),
    startsAt: "2026-11-22T10:00:00-08:00",
    endsAt: "2026-11-22T11:00:00-08:00",
  };
  const offlineError = () =>
    Object.assign(new Error("Network unavailable"), { offline: true });

  it("answers from the saved unfiltered list, marked stale, and keeps only the selected days", async () => {
    const api = fakeApi([]);
    api.listEvents.mockRejectedValueOnce(offlineError()).mockResolvedValueOnce({
      data: { events: [onTheDay, inBetween], cursor: null },
      stale: true,
      savedAt: SAVED_AT,
    });
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays, filters: { ...EMPTY_FILTERS, tags: ["food"] } },
      beforeTheDays,
    );
    await controller.loadEvents();
    const [rangedParams] = api.listEvents.mock.calls[0];
    const [unfilteredParams] = api.listEvents.mock.calls[1];
    expect(rangedParams).toHaveProperty("before");
    expect(unfilteredParams).toEqual({
      limit: rangedParams.limit,
      tag: ["food"],
    });
    expect(store.get()).toMatchObject({
      events: [onTheDay, inBetween],
      stale: true,
      savedAt: SAVED_AT,
      loading: false,
      error: null,
    });
    expect(controller.visibleEvents()).toEqual([onTheDay]);
  });

  it("follows every saved unfiltered page, as without a date range", async () => {
    const api = fakeApi([]);
    api.listEvents
      .mockRejectedValueOnce(offlineError())
      .mockResolvedValueOnce({
        data: { events: [onTheDay], cursor: "page2" },
        stale: true,
      })
      .mockResolvedValueOnce({
        data: { events: [inBetween], cursor: null },
        stale: true,
      });
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledTimes(3);
    expect(api.listEvents.mock.calls[2][0]).toMatchObject({ cursor: "page2" });
    expect(api.listEvents.mock.calls[2][0]).not.toHaveProperty("before");
    expect(store.get()).toMatchObject({
      events: [onTheDay, inBetween],
      cursor: null,
      stale: true,
      savedListIncomplete: false,
    });
  });

  it("lists the saved pages it has when a later page was never saved", async () => {
    const api = fakeApi([]);
    api.listEvents
      .mockRejectedValueOnce(offlineError())
      .mockResolvedValueOnce({
        data: { events: [onTheDay, inBetween], cursor: "page2" },
        stale: true,
        savedAt: SAVED_AT,
      })
      .mockRejectedValueOnce(offlineError());
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledTimes(3);
    expect(store.get()).toMatchObject({
      events: [onTheDay, inBetween],
      cursor: null,
      stale: true,
      savedAt: SAVED_AT,
      savedListIncomplete: true,
      loading: false,
      error: null,
    });
    expect(controller.visibleEvents()).toEqual([onTheDay]);
  });

  it("clears the incomplete mark once a later load gets the whole list", async () => {
    const api = fakeApi([]);
    api.listEvents
      .mockRejectedValueOnce(offlineError())
      .mockResolvedValueOnce({
        data: { events: [onTheDay], cursor: "page2" },
        stale: true,
      })
      .mockRejectedValueOnce(offlineError())
      .mockResolvedValueOnce({
        data: { events: [onTheDay, inBetween], cursor: null },
        stale: false,
      });
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(store.get().savedListIncomplete).toBe(true);
    await controller.loadEvents();
    expect(store.get()).toMatchObject({
      events: [onTheDay, inBetween],
      stale: false,
      savedListIncomplete: false,
    });
  });

  it("still fails when a later saved page fails for another reason", async () => {
    const api = fakeApi([]);
    api.listEvents
      .mockRejectedValueOnce(offlineError())
      .mockResolvedValueOnce({
        data: { events: [onTheDay], cursor: "page2" },
        stale: true,
      })
      .mockRejectedValueOnce(
        Object.assign(new Error("HTTP 500"), { status: 500 }),
      );
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(store.get()).toMatchObject({
      loading: false,
      error: LOAD_EVENTS_FAILED_MESSAGE,
      savedListIncomplete: false,
    });
  });

  it("drops a partial saved list when a newer load has started", async () => {
    let failLaterPage;
    const api = fakeApi([]);
    api.listEvents
      .mockRejectedValueOnce(offlineError())
      .mockResolvedValueOnce({
        data: { events: [inBetween], cursor: "page2" },
        stale: true,
      })
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (failLaterPage = reject)),
      )
      .mockResolvedValueOnce({
        data: { events: [onTheDay], cursor: null },
        stale: false,
      });
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    const olderLoad = controller.loadEvents();
    await vi.waitFor(() => expect(failLaterPage).toBeTypeOf("function"));
    await controller.loadEvents();
    failLaterPage(offlineError());
    await olderLoad;
    expect(store.get()).toMatchObject({
      events: [onTheDay],
      savedListIncomplete: false,
      error: null,
    });
  });

  it("uses the ranged answer and asks nothing more when it arrives", async () => {
    const api = fakeApi([{ events: [onTheDay], cursor: null }]);
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledOnce();
    expect(store.get()).toMatchObject({
      events: [onTheDay],
      stale: false,
      error: null,
    });
  });

  it("still reports offline when the unfiltered list is not saved either", async () => {
    const api = fakeApi([]);
    api.listEvents.mockRejectedValue(offlineError());
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    expect(store.get()).toMatchObject({
      loading: false,
      error: OFFLINE_NO_EVENTS_MESSAGE,
      savedListIncomplete: false,
    });
  });

  it("does not retry a server error", async () => {
    const api = fakeApi([]);
    api.listEvents.mockRejectedValue(
      Object.assign(new Error("HTTP 500"), { status: 500 }),
    );
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledOnce();
    expect(store.get().error).toBe(LOAD_EVENTS_FAILED_MESSAGE);
  });

  it("does not retry an offline load without a date filter", async () => {
    const api = fakeApi([]);
    api.listEvents.mockRejectedValue(offlineError());
    const { controller, store } = setup(api);
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledOnce();
    expect(store.get().error).toBe(OFFLINE_NO_EVENTS_MESSAGE);
  });

  it("skips the fallback when a newer load has started", async () => {
    let failRangedLoad;
    const api = fakeApi([]);
    api.listEvents
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (failRangedLoad = reject)),
      )
      .mockResolvedValueOnce({
        data: { events: [onTheDay], cursor: null },
        stale: false,
      });
    const { controller, store } = setup(
      api,
      { dateFilter: twoDays },
      beforeTheDays,
    );
    const olderLoad = controller.loadEvents();
    await controller.loadEvents();
    failRangedLoad(offlineError());
    await olderLoad;
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    expect(store.get()).toMatchObject({ events: [onTheDay], error: null });
  });
});

describe("eventsController picked search suggestions (#13)", () => {
  const placeEvent = (key, place) => ({
    ...eventAt(key),
    location: { name: place },
  });

  it("keeps only the picked place and follows every page", async () => {
    const api = fakeApi([
      {
        events: [placeEvent(1, "Price Center"), placeEvent(2, "Geisel")],
        cursor: "a",
      },
      { events: [placeEvent(3, "price center")], cursor: null },
    ]);
    const { controller, store } = setup(api, {
      filters: {
        ...EMPTY_FILTERS,
        searchText: "Price Center",
        searchChoice: {
          type: "place",
          value: "price center",
          label: "Price Center",
        },
      },
    });
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    expect(api.listEvents.mock.calls[0][0].q).toBe("Price Center");
    expect(store.get().events.map(({ uri }) => uri)).toEqual([
      eventAt(1).uri,
      eventAt(3).uri,
    ]);
  });

  it("stops once a picked event is found, with nothing more to load", async () => {
    const api = fakeApi([
      { events: [eventAt(1)], cursor: "a" },
      { events: [eventAt(2)], cursor: "b" },
    ]);
    const { controller, store } = setup(api, {
      filters: {
        ...EMPTY_FILTERS,
        searchChoice: {
          type: "event",
          value: eventAt(2).uri,
          label: "Event 2",
        },
      },
    });
    await controller.loadEvents();
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    expect(store.get()).toMatchObject({ events: [eventAt(2)], cursor: null });
  });

  it("reloads when a suggestion is picked, and lists only its matches", async () => {
    const api = fakeApi([
      { events: [eventAt(1), eventAt(2)], cursor: null },
      { events: [eventAt(1), eventAt(2)], cursor: null },
    ]);
    const { controller, store } = setup(api);
    await controller.loadEvents();
    store.set({
      filters: {
        ...store.get().filters,
        searchChoice: {
          type: "event",
          value: eventAt(1).uri,
          label: "Event 1",
        },
      },
    });
    expect(controller.visibleEvents()).toEqual([eventAt(1)]);
    await controller.changeFilters({ searchChoice: null });
    await vi.waitFor(() => expect(api.listEvents).toHaveBeenCalledTimes(2));
  });

  it("drops a picked club when another group is chosen in the Group menu", async () => {
    const api = fakeApi([
      { events: [], cursor: null },
      { events: [], cursor: null },
    ]);
    const { controller, store } = setup(api);
    await controller.loadEvents();
    store.set({
      filters: {
        ...store.get().filters,
        searchText: "Chess",
        searchChoice: {
          type: "club",
          value: "at://club/chess",
          label: "Chess",
        },
      },
    });
    await controller.changeFilters({ group: "at://club/robotics" });
    expect(store.get().filters).toMatchObject({
      group: "at://club/robotics",
      searchChoice: null,
      searchText: "",
    });
  });
});

describe("eventsController.loadMonthEvents (#13)", () => {
  it("asks for the month's time range with the current filters, on every page", async () => {
    const atTheVenue = {
      ...eventAt(1),
      location: { name: "Price Center" },
    };
    const elsewhere = { ...eventAt(2), location: { name: "Geisel" } };
    const api = fakeApi([
      { events: [atTheVenue], cursor: "a" },
      { events: [elsewhere], cursor: null },
    ]);
    const searchChoice = {
      type: "place",
      value: "price center",
      label: "Price Center",
    };
    const { controller, store } = setup(
      api,
      { filters: { ...EMPTY_FILTERS, tags: ["food"], searchChoice } },
      () => new Date("2026-11-20T12:00:00-08:00"),
    );
    const events = await controller.loadMonthEvents("2026-12-01", "2027-01-01");
    expect(events).toEqual([atTheVenue]);
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    for (const [params] of api.listEvents.mock.calls)
      expect(params).toMatchObject({
        tag: ["food"],
        limit: 100,
        after: "2026-12-01T08:00:00.000Z",
      });
    expect(api.listEvents.mock.calls[1][0].cursor).toBe("a");
    expect(store.get().events).toEqual([]);
  });

  it("stops at a repeated cursor", async () => {
    const api = fakeApi([
      { events: [eventAt(1)], cursor: "same" },
      { events: [eventAt(2)], cursor: "same" },
    ]);
    const { controller } = setup(api);
    const events = await controller.loadMonthEvents("2026-12-01", "2027-01-01");
    expect(api.listEvents).toHaveBeenCalledTimes(2);
    expect(events).toEqual([eventAt(1), eventAt(2)]);
  });
});
