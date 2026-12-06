import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import fullFixture from "../../fixtures/event/valid/full.json";
import {
  jsonResponse,
  lexiconEventView,
  memoryStorage,
  sampleEvent,
  testConfig,
} from "./helpers.js";
import { eventDayKey } from "../src/events/eventDays.js";
import { eventHash } from "../src/router.js";
import { PENDING_EVENT_NOTICE } from "../src/views/detail/detailArticle.js";
import { DELETE_CONFIRMATION_ACTIONS } from "../src/views/deleteConfirmation.js";
import { closeDialog } from "../src/dom.js";

const { start, LOGIN_TO_POST_REASON } = await import("../src/app.js");
const { INDEXER_RECONCILE_DELAY_MS } = await import("../src/appConnections.js");
const { pendingEventView, upsertEvent, keepPending } =
  await import("../src/events/eventList.js");
const { reportStartupFailure } = await import("../src/startupProblems.js");
const {
  reportRestoredLogins,
  LOGIN_CANCELLED_MESSAGE,
  LOGIN_FAILED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} = await import("../src/login/loginSetup.js");
const { OAuthCallbackError, TokenRefreshError } =
  await import("@atproto/oauth-client-browser");
const { OAUTH_CLIENT_SESSION_KEY } =
  await import("../src/login/savedLoginHints.js");

const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

function routes(url) {
  const path = url.split("?")[0];
  return {
    "/api/config": {
      devMode: true,
      jetstreamEnabled: false,
      eventNsid: "app.communitymap.event",
      listenerNsid: "app.communitymap.listener",
    },
    "/api/events": {
      events: [
        sampleEvent({
          startsAt: new Date(Date.now() + 3600e3).toISOString(),
          endsAt: new Date(Date.now() + 7200e3).toISOString(),
        }),
      ],
      cursor: null,
    },
    "/api/tags": [{ value: "food", count: 1 }],
    "/api/groups": [
      {
        value: "at://did:plc:abc/app.communitymap.group/triton-eats",
        label: "triton-eats",
        count: 1,
      },
    ],
    "/api/subscriptions": [],
  }[path];
}

describe("app (smoke)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("boots in demo mode and renders events, tags and the Create event button", async () => {
    document.documentElement.innerHTML = html.replace(
      /<script[^>]*><\/script>/,
      "",
    );
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    const mapInstance = {
      setView() {
        return this;
      },
      invalidateSize: vi.fn(),
      getSize: () => ({ x: 800, y: 600 }),
      fitBounds: vi.fn(),
    };
    const layer = {
      addTo() {
        return this;
      },
      clearLayers: vi.fn(),
      addLayer: vi.fn(),
    };
    const marker = {
      on() {
        return this;
      },
      addTo() {
        return this;
      },
    };
    const leaflet = {
      map: vi.fn(() => mapInstance),
      tileLayer: vi.fn(() => ({ addTo() {} })),
      layerGroup: vi.fn(() => layer),
      marker: vi.fn(() => marker),
      divIcon: vi.fn((options) => options),
    };
    vi.stubGlobal("L", leaflet);
    const fetchMock = vi.fn(async (url) =>
      jsonResponse(routes(url) ?? { error: "nf" }, routes(url) ? 200 : 404),
    );
    vi.stubGlobal("fetch", fetchMock);
    await start({
      config: await testConfig(),
      createOAuthProvider: () => null,
    });
    await flush();
    await flush();
    expect(document.querySelectorAll("#list article")).toHaveLength(1);
    expect(document.querySelector("#filters .chip").textContent).toBe("#food");
    expect(document.querySelector("#account").textContent).toContain(
      "Demo mode",
    );
    expect(document.querySelector("#account").textContent).toContain(
      "Create event",
    );
    // Location is never sent to the backend.
    expect(
      fetchMock.mock.calls.every(([url]) => !/lat|lng|near/i.test(url)),
    ).toBe(true);

    document.querySelector("#filters .chip").click();
    await flush();
    expect(
      fetchMock.mock.calls.some(
        ([url]) => url.startsWith("/api/events?") && url.includes("tag=food"),
      ),
    ).toBe(true);

    // Changing the sort order refetches events with the new order.
    const sortSelect = document.querySelector("#filter-sort");
    sortSelect.value = "newest";
    sortSelect.dispatchEvent(new Event("change"));
    await flush();
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          url.startsWith("/api/events?") && url.includes("sort=newest"),
      ),
    ).toBe(true);
    expect(document.querySelector("#list h2").textContent).toBe("Newest");
    sortSelect.value = "soonest";
    sortSelect.dispatchEvent(new Event("change"));
    await flush();

    expect(document.querySelector("[role=tablist]")).toBeNull();
    expect(document.querySelector("#panel-map").hidden).toBe(false);
    expect(document.querySelector("#panel-list").hidden).toBe(false);
    expect(document.querySelector("#map .map")).not.toBeNull();
    expect(leaflet.map).toHaveBeenCalledTimes(1);
    expect(leaflet.marker).toHaveBeenCalledWith(
      [32.8797, -117.2362],
      expect.any(Object),
    );

    // Date filtering must include later pages, and update the list and map together.
    // Days are on the Pacific calendar (the zone the site shows times in), so the
    // events are placed at Pacific noon whatever zone the test machine is in.
    const todayKey = eventDayKey(new Date());
    const todayStart = new Date(`${todayKey}T12:00:00-08:00`);
    const tomorrow = new Date(+todayStart + 86_400_000);
    const todayEvent = sampleEvent({
      uri: "at://today",
      name: "Selected day event",
      startsAt: todayStart.toISOString(),
      endsAt: new Date(+todayStart + 3600e3).toISOString(),
    });
    const tomorrowEvent = sampleEvent({
      uri: "at://tomorrow",
      name: "Other day event",
      startsAt: tomorrow.toISOString(),
      endsAt: new Date(+tomorrow + 3600e3).toISOString(),
    });
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/events?"))
        return jsonResponse(
          url.includes("cursor=page2")
            ? { events: [todayEvent], cursor: null }
            : { events: [tomorrowEvent], cursor: "page2" },
        );
      return jsonResponse(routes(url) ?? [], 200);
    });
    document.querySelector(".date-filter__trigger").click();
    // The calendar's code loads on the first press.
    await vi.waitFor(() =>
      expect(
        document.querySelector(`[data-date="${todayKey}"]`),
      ).not.toBeNull(),
    );
    document.querySelector(`[data-date="${todayKey}"]`).click();
    [...document.querySelectorAll("#event-date-picker button")]
      .find((button) => button.textContent === "Apply")
      .click();
    await flush();
    await flush();
    expect(
      fetchMock.mock.calls.some(([url]) => url.includes("cursor=page2")),
    ).toBe(true);
    expect(document.querySelector("#list").textContent).toContain(
      "Selected day event",
    );
    expect(document.querySelector("#list").textContent).not.toContain(
      "Other day event",
    );
    expect(leaflet.marker).toHaveBeenLastCalledWith(
      [32.8797, -117.2362],
      expect.objectContaining({
        title: "Selected day event",
        alt: expect.stringMatching(/^Map pin: Selected day event, /),
      }),
    );
  });

  it("loads the next page of events when Load more is clicked", async () => {
    const fetchMock = await bootApp((url) =>
      url.startsWith("/api/events?") && !url.includes("cursor=")
        ? jsonResponse({ events: [sampleEvent()], cursor: "page2" })
        : null,
    );
    [...document.querySelectorAll("#list button")]
      .find((button) => button.textContent === "Load more")
      .click();
    await flush();
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          url.startsWith("/api/events?") && url.includes("cursor=page2"),
      ),
    ).toBe(true);
  });

  it("opens an event in the detail pane via a shareable URL, and handles bad links", async () => {
    const upcoming = sampleEvent({
      startsAt: new Date(Date.now() + 3600e3).toISOString(),
      endsAt: new Date(Date.now() + 7200e3).toISOString(),
    });
    const fetchMock = await bootApp((url) => {
      if (!url.startsWith("/api/event?")) return null;
      const uri = new URLSearchParams(url.split("?")[1]).get("uri");
      return uri === upcoming.uri
        ? jsonResponse(upcoming)
        : jsonResponse({ error: "nf" }, 404);
    });
    const mapPanel = document.querySelector("#panel-map");
    const detailPanel = document.querySelector("#panel-detail");
    expect(detailPanel.hidden).toBe(true);

    // Card click → the detail takes the list's place, beside the map (#13), and the
    // URL is shareable.
    document.querySelector("#list article .card__title button").click();
    await flush();
    await flush();
    expect(location.hash).toBe("#/event/did:plc:abc/3kabc");
    expect(mapPanel.hidden).toBe(false);
    expect(document.querySelector("#list").hidden).toBe(true);
    expect(detailPanel.hidden).toBe(false);
    expect(detailPanel.querySelector("#detail-title").textContent).toBe(
      "Taco Tuesday",
    );
    expect(detailPanel.querySelector(".detail__host").textContent).toBe(
      "@alice.test",
    );
    expect(
      fetchMock.mock.calls.some(([url]) => url.startsWith("/api/event?")),
    ).toBe(true);

    // Subscribing while logged out asks the user to log in first (#19). The login
    // code loads on that first request (a logged-out visit skips it at startup).
    detailPanel.querySelector("[data-action=subscribe]").click();
    await vi.waitFor(() =>
      expect(document.querySelector("#login-reason")?.textContent).toBe(
        "Log in to subscribe to this event.",
      ),
    );

    // Made-up event URL → friendly not-found page.
    location.hash = "#/event/did:plc:nobody/doesnotexist";
    await flush();
    await flush();
    expect(detailPanel.querySelector("#detail-title").textContent).toBe(
      "Event not found",
    );

    // Back → map returns and the URL is clean.
    [...detailPanel.querySelectorAll("button")]
      .find((button) => button.textContent.includes("Back"))
      .click();
    await flush();
    expect(location.hash).toBe("");
    expect(mapPanel.hidden).toBe(false);
    expect(detailPanel.hidden).toBe(true);
  });

  /** A valid, upcoming lexicon event (shared full fixture, shifted into the future). */
  const upcomingLexiconEvent = () =>
    lexiconEventView(fullFixture.record, {
      startsAt: new Date(Date.now() + 3600e3).toISOString(),
      endsAt: new Date(Date.now() + 7200e3).toISOString(),
    });

  /**
   * Routes serving one lexicon event from the feed and from GET /api/event.
   * @param {object} event
   * @param {{inFeed?: boolean}} [options]
   */
  const lexiconRoutes =
    (event, { inFeed = true } = {}) =>
    (url) => {
      if (url.startsWith("/api/events?"))
        return jsonResponse({ events: inFeed ? [event] : [], cursor: null });
      if (!url.startsWith("/api/event?")) return null;
      const uri = new URLSearchParams(url.split("?")[1]).get("uri");
      return uri === event.uri
        ? jsonResponse(event)
        : jsonResponse({ error: "NotFound" }, 404);
    };

  /** The facts a user checks on the detail page (mirrors e2e test 1 of #14). */
  const detailFacts = (panel) => ({
    title: panel.querySelector("#detail-title").textContent,
    location: panel.querySelector(".detail__facts").textContent,
    tags: [...panel.querySelectorAll(".detail__tags li")].map(
      (listItem) => listItem.textContent,
    ),
    host: panel.querySelector(".detail__host").textContent,
    group: panel.querySelector(".detail__group").textContent,
    hasWhen: Boolean(panel.querySelector("time.detail__when")),
    warned: Boolean(panel.querySelector(".detail__invalid")),
  });

  it("shows a lexicon event from its feed card with all its details", async () => {
    const event = upcomingLexiconEvent();
    await bootApp(lexiconRoutes(event));
    document.querySelector("#list article .card__title button").click();
    await flush();
    await flush();
    const panel = document.querySelector("#panel-detail");
    expect(location.hash).toBe(eventHash(event.uri));
    const facts = detailFacts(panel);
    expect(facts).toMatchObject({
      title: "Triton Hackathon Kickoff",
      tags: ["#hackathon", "#cse", "#free-food"],
      host: "@host.test",
      group: "3lbxq7k2mzs2a",
      hasWhen: true,
      warned: false,
    });
    expect(facts.location).toContain("Price Center Ballroom East");
  });

  it("loads the same lexicon event when its shared link is opened in a fresh app", async () => {
    const event = upcomingLexiconEvent();
    await bootApp(lexiconRoutes(event));
    document.querySelector("#list article .card__title button").click();
    await flush();
    await flush();
    const fromFeed = detailFacts(document.querySelector("#panel-detail"));

    // Fresh page load at the shared URL, with nothing in the feed to fall back on.
    const fetchMock = await bootApp(lexiconRoutes(event, { inFeed: false }), {
      initialUrl: `/${eventHash(event.uri)}`,
    });
    await flush();
    const panel = document.querySelector("#panel-detail");
    expect(panel.hidden).toBe(false);
    expect(detailFacts(panel)).toEqual(fromFeed);
    expect(
      fetchMock.mock.calls.some(([url]) =>
        url.startsWith(`/api/event?uri=${encodeURIComponent(event.uri)}`),
      ),
    ).toBe(true);
  });

  it("shows Event not found when a made-up link is opened in a fresh app", async () => {
    await bootApp(lexiconRoutes(upcomingLexiconEvent()), {
      initialUrl: "/#/event/did:plc:madeup/doesnotexist",
    });
    await flush();
    expect(
      document.querySelector("#panel-detail #detail-title").textContent,
    ).toBe("Event not found");
  });
});

/**
 * Boot the app against fake fetch/Leaflet. `extraRoute(url)` may return a response
 * to override the default routes. `initialUrl` is the address the page "loads" at, so a
 * test can open a shared link (e.g. "/#/event/did:plc:abc/3kabc") in a fresh app.
 * @param {(url: string) => object|null} [extraRoute]
 * @param {{initialUrl?: string, authProvider?: object|null}} [options] `authProvider`
 *   replaces the real OAuth one (default: none, so tests never touch IndexedDB)
 * @returns {Promise<import('vitest').Mock>} the fetch mock
 */
/**
 * The URL a page is opened at when the browser comes back from the Bluesky sign-in page
 * with this fake provider's outcome (a failed or completed sign-in), or null when the
 * fake does not stand for a return from that page.
 * @param {object|null} authProvider - from fakeAuthProvider
 * @returns {string|null} - e.g. "/#state=from-login&code=abc"
 */
function oAuthCallbackUrlFor(authProvider) {
  if (authProvider?.lastLoginFailure)
    return "/#state=from-login&error=access_denied";
  if (authProvider?.returnTo) return "/#state=from-login&code=abc";
  return null;
}

async function bootApp(
  extraRoute = () => null,
  { initialUrl = "/", authProvider = null } = {},
) {
  // The fake stands in for the OAuth library, so leave the traces the library leaves:
  // the sign-in result in the URL, and its saved-session key (startup looks for both).
  history.replaceState(
    null,
    "",
    oAuthCallbackUrlFor(authProvider) ?? initialUrl,
  );
  document.documentElement.innerHTML = html.replace(
    /<script[^>]*><\/script>/,
    "",
  );
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
  if (authProvider?.active)
    localStorage.setItem(OAUTH_CLIENT_SESSION_KEY, authProvider.session.did);
  const fakeLayer = () => ({
    addTo() {
      return this;
    },
    on() {
      return this;
    },
    getLatLng() {
      return [0, 0];
    },
    getZoom() {
      return 15;
    },
    setIcon() {},
    setZIndexOffset() {},
    getElement() {},
    flyTo() {},
    flyToBounds() {},
    setView() {
      return this;
    },
    clearLayers() {},
    addLayer() {},
    invalidateSize() {},
    getSize() {
      return { x: 800, y: 600 };
    },
    fitBounds() {},
    remove() {},
  });
  vi.stubGlobal("L", {
    map: vi.fn(fakeLayer),
    tileLayer: vi.fn(fakeLayer),
    layerGroup: vi.fn(fakeLayer),
    marker: vi.fn(fakeLayer),
    divIcon: vi.fn((options) => options),
  });
  const fetchMock = vi.fn(async (url, requestInit) => {
    const overrideResponse = extraRoute(url);
    if (overrideResponse) return overrideResponse;
    if (url.startsWith("/api/subscriptions") && requestInit?.method === "POST")
      return jsonResponse({ ok: true });
    const body = routes(url);
    return jsonResponse(body ?? { error: "nf" }, body ? 200 : 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  await start({
    config: await testConfig(),
    createOAuthProvider: () => authProvider,
  });
  await flush();
  await flush();
  return fetchMock;
}

/** One day and one hour, in milliseconds (for building form times). */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_MINUTE_MS = 60 * 1000;

/**
 * Format a Date the way <input type="datetime-local"> expects, in local time.
 * @param {Date} date
 * @returns {string} e.g. "2026-12-01T18:00"
 */
const toLocalInputValue = (date) =>
  new Date(date - date.getTimezoneOffset() * ONE_MINUTE_MS)
    .toISOString()
    .slice(0, 16);

/**
 * Open the compose form from the header, fill in a valid new event and submit it. The
 * form is loaded on first use (createDeferredView), so this waits for it to appear.
 * @param {string} eventName the new event's name
 * @returns {Promise<void>} - resolves once the form was submitted
 */
async function postEventFromComposeForm(eventName) {
  [...document.querySelectorAll("#account button")]
    .find((button) => button.textContent === "Create event")
    .click();
  const form = await vi.waitFor(() => {
    const composeForm = document.querySelector("form.compose");
    if (!composeForm) throw new Error("the compose form is still loading");
    return composeForm;
  });
  const startsAt = new Date(Date.now() + ONE_DAY_MS);
  const formValues = {
    name: eventName,
    startsAt: toLocalInputValue(startsAt),
    endsAt: toLocalInputValue(new Date(+startsAt + ONE_HOUR_MS)),
    locationName: "Geisel",
    // Every event needs a map position (lexicons/app/communitymap/event.json).
    lat: "32.8812",
    lng: "-117.2375",
  };
  for (const [fieldName, value] of Object.entries(formValues))
    form.elements[fieldName].value = value;
  form.requestSubmit();
}

/**
 * Boot the app with a fake backend that records demo-mode writes and has not indexed
 * any new event yet (GET /api/event answers 404, like a real AppView before Jetstream
 * delivers the record).
 * @returns {Promise<{postedCommits: object[], fetchMock: import('vitest').Mock}>}
 */
async function bootAppWithUnindexedWrites() {
  const postedCommits = [];
  const fetchMock = await bootApp((url) => {
    if (url === "/api/dev/records") return jsonResponse({ ok: true });
    if (url.startsWith("/api/event?")) return jsonResponse({}, 404);
    return null;
  });
  fetchMock.mockImplementation(
    ((originalImplementation) => async (url, requestInit) => {
      if (url === "/api/dev/records")
        postedCommits.push(JSON.parse(requestInit.body));
      return originalImplementation(url, requestInit);
    })(fetchMock.getMockImplementation()),
  );
  return { postedCommits, fetchMock };
}

describe("posting an event (#8) with the detail pane (#14)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("lists the new event and opens its detail pane before it is indexed", async () => {
    const { postedCommits } = await bootAppWithUnindexedWrites();
    await postEventFromComposeForm("Optimistic jam");
    // Saving computes the record's CID first (async), then posts the commit.
    await vi.waitFor(() => expect(postedCommits).toHaveLength(1));
    await flush();

    expect(postedCommits).toHaveLength(1);
    expect(postedCommits[0].commit.operation).toBe("create");
    expect(document.querySelector("#list").textContent).toContain(
      "Optimistic jam",
    );
    // The router opened the new event's shareable route ...
    const newEventUri = `at://${postedCommits[0].did}/app.communitymap.event/${postedCommits[0].commit.rkey}`;
    expect(location.hash).toBe(eventHash(newEventUri));
    // ... and the pane kept the local copy although the AppView answered 404.
    const title = document.getElementById("detail-title");
    expect(title.textContent).toBe("Optimistic jam");
    expect(title.closest("article").textContent).toContain(
      PENDING_EVENT_NOTICE,
    );
    expect(document.body.textContent).not.toContain("Event not found");
  });

  it("keeps the pending event listed through the reload that follows the save", async () => {
    const { fetchMock } = await bootAppWithUnindexedWrites();
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      await postEventFromComposeForm("Still here");
      await vi.waitFor(() =>
        expect(document.querySelector("#list").textContent).toContain(
          "Still here",
        ),
      );
      const listCallsBefore = fetchMock.mock.calls.filter(([url]) =>
        url.startsWith("/api/events"),
      ).length;
      await vi.advanceTimersByTimeAsync(INDEXER_RECONCILE_DELAY_MS);
      const listCallsAfter = fetchMock.mock.calls.filter(([url]) =>
        url.startsWith("/api/events"),
      ).length;
      expect(listCallsAfter).toBeGreaterThan(listCallsBefore);
      expect(document.querySelector("#list").textContent).toContain(
        "Still here",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("connects the host's detail pane buttons to the compose form, the clipboard and the router", async () => {
    const { postedCommits } = await bootAppWithUnindexedWrites();
    const clipboard = { writeText: vi.fn(async () => {}) };
    vi.stubGlobal("navigator", { clipboard });
    await postEventFromComposeForm("Host jam");
    await vi.waitFor(() => expect(postedCommits).toHaveLength(1));
    await flush();
    const detailPanel = document.querySelector("#panel-detail");
    const buttonLabelled = (label) =>
      [...detailPanel.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      );

    // Copy link and Copy coordinates write to the clipboard.
    buttonLabelled("Copy link").click();
    await vi.waitFor(() =>
      expect(clipboard.writeText).toHaveBeenCalledWith(
        expect.stringContaining(location.hash),
      ),
    );
    buttonLabelled("Copy coordinates").click();
    await vi.waitFor(() =>
      expect(clipboard.writeText).toHaveBeenLastCalledWith(
        expect.stringContaining("32.8812"),
      ),
    );

    // Edit opens the compose form on this event.
    detailPanel.querySelector("[data-action=edit]").click();
    await vi.waitFor(() =>
      expect(document.querySelector("form.compose").elements.name.value).toBe(
        "Host jam",
      ),
    );
    closeDialog(document.querySelector("form.compose").closest("dialog"));

    // Delete, once confirmed, removes the event and leaves its pane for the map.
    detailPanel.querySelector("[data-action=delete]").click();
    detailPanel
      .querySelector(`[data-action=${DELETE_CONFIRMATION_ACTIONS.confirm}]`)
      .click();
    await vi.waitFor(() => expect(postedCommits).toHaveLength(2));
    await vi.waitFor(() => expect(location.hash).toBe(""));
    expect(postedCommits[1].commit.operation).toBe("delete");
    expect(document.querySelector("#panel-detail").hidden).toBe(true);
    expect(document.querySelector("#list").textContent).not.toContain(
      "Host jam",
    );
  });
});

describe("optimistic event helpers (#8)", () => {
  const savedEvent = {
    uri: "at://did:plc:me/app.communitymap.event/r1",
    cid: "bafyX",
    record: {
      name: "Jam",
      startsAt: "2026-11-12T18:00:00.000Z",
      endsAt: "2026-11-12T20:00:00.000Z",
      location: { name: "Geisel" },
      createdAt: "2026-11-01T00:00:00.000Z",
    },
  };

  it("builds a pending EventView from the written record", () => {
    const duringEvent = Date.parse("2026-11-12T19:00:00Z");
    const pendingEvent = pendingEventView(
      savedEvent,
      { did: "did:plc:me", handle: "me.test" },
      duringEvent,
    );
    expect(pendingEvent).toMatchObject({
      uri: savedEvent.uri,
      cid: "bafyX",
      name: "Jam",
      authorDid: "did:plc:me",
      authorHandle: "me.test",
      source: "atproto",
      tags: [],
      updates: [],
      status: "live",
      pending: true,
    });
    expect(
      pendingEventView(savedEvent, null, Date.parse("2026-11-01")).status,
    ).toBe("upcoming");
  });

  it("keeps an edited event's announcements and first-indexed time (listener posts)", () => {
    const announcement = {
      text: "Moved to Room 2 #jam",
      createdAt: "2026-11-11T09:00:00.000Z",
    };
    const previousEvent = sampleEvent({
      uri: savedEvent.uri,
      indexedAt: "2026-11-01T00:00:05.000Z",
      updates: [announcement],
    });
    const editedEvent = pendingEventView(
      savedEvent,
      null,
      Date.parse("2026-11-11T10:00:00Z"),
      previousEvent,
    );
    expect(editedEvent.updates).toEqual([announcement]);
    expect(editedEvent.indexedAt).toBe("2026-11-01T00:00:05.000Z");
    expect(editedEvent.updatedAt).toBe("2026-11-11T10:00:00.000Z");
  });

  it("upserts by uri", () => {
    const firstEvent = sampleEvent({ uri: "a" });
    const secondEvent = sampleEvent({ uri: "b" });
    expect(
      upsertEvent([firstEvent], secondEvent).map((event) => event.uri),
    ).toEqual(["b", "a"]);
    const renamedFirstEvent = { ...firstEvent, name: "changed" };
    expect(upsertEvent([secondEvent, firstEvent], renamedFirstEvent)).toEqual([
      secondEvent,
      renamedFirstEvent,
    ]);
  });

  it("keeps unindexed pending events after a reload, until the server copy or the lifetime ends", () => {
    const nowMs = 1_000_000;
    const recentlyPosted = {
      uri: "p",
      pending: true,
      pendingSince: nowMs - 1000,
    };
    const longAgoPosted = {
      uri: "o",
      pending: true,
      pendingSince: nowMs - 10 * ONE_MINUTE_MS,
    };
    const fetched = [sampleEvent({ uri: "x" })];
    expect(
      keepPending(fetched, [recentlyPosted, longAgoPosted], nowMs).map(
        (event) => event.uri,
      ),
    ).toEqual(["p", "x"]);
    const indexed = sampleEvent({ uri: "p" });
    expect(keepPending([indexed], [recentlyPosted], nowMs)).toEqual([indexed]);
  });
});

describe("reportStartupFailure (#8)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs the error and replaces the list with an alert", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    document.body.innerHTML = '<div id="list"><p>Loading…</p></div>';
    const error = new Error("boom");
    reportStartupFailure(error, document);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("failed to start"),
      error,
    );
    const alert = document.querySelector("#list [role=alert]");
    expect(alert.textContent).toMatch(/reload the page/);
    expect(document.querySelectorAll("#list > *")).toHaveLength(1);
  });

  it("only logs when there is no list to render into", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    document.body.innerHTML = "";
    expect(() => reportStartupFailure("bad", document)).not.toThrow();
    expect(() => reportStartupFailure("bad", null)).not.toThrow();
    expect(consoleError).toHaveBeenCalledTimes(2);
  });
});

/**
 * A fake OAuth provider (see OAuthProvider in src/login/oauthLogin.js) for app-level
 * tests.
 * @param {{loggedIn?: boolean, loginFailure?: unknown, returnTo?: string|null,
 *   answer?: (pathname: string) => Promise<Response>}} [options]
 * @returns {object}
 */
function fakeAuthProvider({
  loggedIn = false,
  loginFailure = null,
  returnTo = null,
  answer = async (pathname) =>
    pathname.includes("describeRepo")
      ? jsonResponse({ handle: "oauth-user.test" })
      : jsonResponse({ records: [] }),
} = {}) {
  const session = { did: "did:plc:oauthuser", fetchHandler: vi.fn(answer) };
  const provider = {
    active: loggedIn,
    lastLoginFailure: loginFailure,
    returnTo,
    session,
    get oAuthSession() {
      return this.active ? session : null;
    },
    oAuthInit: vi.fn(async () => provider.active),
    oAuthRestore: vi.fn(async () => ({
      loggedIn: provider.active,
      loginFailure: provider.lastLoginFailure,
      returnTo: provider.returnTo,
    })),
    startOAuthLogin: vi.fn(async () => {}),
    logout: vi.fn(async () => {
      provider.active = false;
    }),
    invalidateSession: vi.fn(() => {
      provider.active = false;
    }),
  };
  return provider;
}

/** Text of the header's account area. */
const accountText = () => document.querySelector("#account").textContent;

describe("Create event needs a login (#3)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("outside demo mode, a logged-out Create event asks to log in instead of opening the form", async () => {
    await bootApp((url) =>
      url.split("?")[0] === "/api/config"
        ? jsonResponse({ ...routes(url), devMode: false })
        : null,
    );
    expect(accountText()).not.toContain("Demo mode");
    [...document.querySelectorAll("#account button")]
      .find((button) => button.textContent === "Create event")
      .click();
    await vi.waitFor(() =>
      expect(document.querySelector("#login-reason")?.textContent).toBe(
        LOGIN_TO_POST_REASON,
      ),
    );
    expect(
      document.querySelector("form.compose:not([data-login-method])"),
    ).toBeNull();
  });
});

describe("Log in with Bluesky (OAuth, #4) in the app", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("a logged-out visit skips the login code until Log in is clicked", async () => {
    const authProvider = fakeAuthProvider();
    await bootApp(() => null, { authProvider });
    expect(authProvider.oAuthRestore).not.toHaveBeenCalled();
    expect(accountText()).toContain("Log in");
    for (let click = 0; click < 2; click++)
      [...document.querySelectorAll("#account button")]
        .find((button) => button.textContent === "Log in")
        .click();
    await vi.waitFor(() =>
      expect(
        document.querySelector("dialog[aria-labelledby=login-title][open]"),
      ).not.toBeNull(),
    );
    expect(authProvider.oAuthRestore).toHaveBeenCalledTimes(1);
  });

  it("shows a login found only when Log in is clicked, instead of asking again", async () => {
    // e.g. a session saved under a key startup does not know about
    const authProvider = fakeAuthProvider();
    await bootApp(() => null, { authProvider });
    authProvider.active = true;
    [...document.querySelectorAll("#account button")]
      .find((button) => button.textContent === "Log in")
      .click();
    await vi.waitFor(() => expect(accountText()).toContain("@oauth-user.test"));
    expect(
      document.querySelector("dialog[aria-labelledby=login-title][open]"),
    ).toBeNull();
  });

  it("restores an OAuth session at startup and shows the account's handle", async () => {
    const authProvider = fakeAuthProvider({ loggedIn: true });
    await bootApp(() => null, { authProvider });
    expect(authProvider.oAuthRestore).toHaveBeenCalledTimes(1);
    expect(accountText()).toContain("@oauth-user.test");
    expect(accountText()).toContain("Log out");
  });

  it("logging out ends the OAuth session", async () => {
    const authProvider = fakeAuthProvider({ loggedIn: true });
    await bootApp(() => null, { authProvider });
    [...document.querySelectorAll("#account button")]
      .find((button) => button.textContent === "Log out")
      .click();
    await flush();
    expect(authProvider.logout).toHaveBeenCalledTimes(1);
    expect(accountText()).not.toContain("@oauth-user.test");
  });

  it("returns to the route the login started from", async () => {
    const authProvider = fakeAuthProvider({
      loggedIn: true,
      returnTo: "#/subscriptions",
    });
    await bootApp(() => null, { authProvider });
    expect(location.hash).toBe("#/subscriptions");
  });

  it("the login dialog offers Bluesky first and starts the redirect with the current route", async () => {
    const authProvider = fakeAuthProvider();
    await bootApp(() => null, { authProvider, initialUrl: "/#/subscriptions" });
    [...document.querySelectorAll("#account button")]
      .find((button) => button.textContent === "Log in")
      .click();
    // The login dialog is created on first use (createDeferredView).
    const dialog = await vi.waitFor(() => {
      const loginDialog = document.querySelector(
        "dialog[aria-labelledby=login-title][open]",
      );
      if (!loginDialog) throw new Error("the login dialog is still loading");
      return loginDialog;
    });
    const [firstTab] = dialog.querySelectorAll("[role=tab]");
    expect(firstTab.getAttribute("aria-selected")).toBe("true");
    const oAuthForm = dialog.querySelector("#login-panel-oauth form");
    oAuthForm.elements.handle.value = "alice.test";
    oAuthForm.requestSubmit();
    await flush();
    expect(authProvider.startOAuthLogin).toHaveBeenCalledWith("alice.test", {
      returnTo: "#/subscriptions",
    });
  });

  it("a denied consent on the Bluesky page shows 'Login cancelled.'", async () => {
    const denied = new OAuthCallbackError(
      new URLSearchParams({ error: "access_denied" }),
    );
    await bootApp(() => null, {
      authProvider: fakeAuthProvider({ loginFailure: denied }),
    });
    expect(document.querySelector("#toasts").textContent).toContain(
      LOGIN_CANCELLED_MESSAGE,
    );
  });

  it("an expired OAuth session logs the user out with a message", async () => {
    const authProvider = fakeAuthProvider({
      loggedIn: true,
      answer: async (pathname) => {
        if (pathname.includes("describeRepo"))
          return jsonResponse({ handle: "oauth-user.test" });
        throw new TokenRefreshError("did:plc:oauthuser", "refresh failed");
      },
    });
    await bootApp(() => null, { authProvider });
    await flush();
    expect(document.querySelector("#toasts").textContent).toContain(
      SESSION_EXPIRED_MESSAGE,
    );
    expect(accountText()).not.toContain("@oauth-user.test");
  });
});

describe("reportRestoredLogins", () => {
  /** A RestoreSummary (see src/login/loginMethods.js) with some fields set. */
  const summary = (fields) => ({
    cancelled: false,
    loginFailures: [],
    unavailable: [],
    returnTo: null,
    ...fields,
  });

  it("says 'Login cancelled.' after a denied consent", () => {
    const toast = vi.fn();
    expect(
      reportRestoredLogins(summary({ cancelled: true }), toast),
    ).toBeNull();
    expect(toast).toHaveBeenCalledWith(LOGIN_CANCELLED_MESSAGE);
  });

  it("reports other failed logins as errors", () => {
    const toast = vi.fn();
    reportRestoredLogins(summary({ loginFailures: [new Error("x")] }), toast);
    expect(toast).toHaveBeenCalledWith(LOGIN_FAILED_MESSAGE, { kind: "error" });
  });

  it("only logs methods that could not start, so the app keeps working", () => {
    const toast = vi.fn();
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unavailable = [
      { methodId: "oauth", error: new TypeError("offline") },
    ];
    reportRestoredLogins(summary({ unavailable }), toast);
    expect(toast).not.toHaveBeenCalled();
    expect(consoleWarn).toHaveBeenCalledWith(
      'Login method "oauth" is unavailable:',
      unavailable[0].error,
    );
    consoleWarn.mockRestore();
  });

  it("returns the route the login started from", () => {
    expect(
      reportRestoredLogins(summary({ returnTo: "#/subscriptions" }), vi.fn()),
    ).toBe("#/subscriptions");
  });
});
