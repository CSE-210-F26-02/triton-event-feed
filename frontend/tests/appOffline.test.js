/**
 * The whole app going offline and back online (#30): the offline banner, the dimmed
 * buttons, and the write actions explained instead of started. Each part is unit-tested
 * in its own file; this checks that app.js connects them.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  jsonResponse,
  memoryStorage,
  sampleEvent,
  testConfig,
} from "./helpers.js";
import { CONNECTION_REQUIRED_MESSAGES } from "../src/connectionGuard.js";
import { PAGE_CONNECTION_STATES } from "../src/views/connectionRequired.js";
import { OFFLINE_BANNER_MESSAGE } from "../src/views/offlineBanner.js";

const { start } = await import("../src/app.js");

const PAGE_HTML = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));
const ONE_HOUR_MS = 3_600_000;

/**
 * The backend's answers, by path (demo mode, one upcoming event).
 * @param {string} url - the requested URL
 * @returns {object|undefined} - the JSON body, or undefined for an unknown path
 */
function backendAnswer(url) {
  const path = url.split("?")[0];
  return {
    "/api/config": { devMode: true, jetstreamEnabled: false },
    "/api/events": {
      events: [
        sampleEvent({
          startsAt: new Date(Date.now() + ONE_HOUR_MS).toISOString(),
          endsAt: new Date(Date.now() + 2 * ONE_HOUR_MS).toISOString(),
        }),
      ],
      cursor: null,
    },
    "/api/tags": [],
    "/api/groups": [],
    "/api/subscriptions": [],
  }[path];
}

/**
 * A Leaflet stand-in with just what the map view calls.
 * @returns {object} - the fake library
 */
function fakeLeaflet() {
  const chainable = {
    addTo() {
      return this;
    },
    on() {
      return this;
    },
    clearLayers: vi.fn(),
    addLayer: vi.fn(),
  };
  return {
    map: vi.fn(() => ({
      setView() {
        return this;
      },
      invalidateSize: vi.fn(),
      getSize: () => ({ x: 800, y: 600 }),
      fitBounds: vi.fn(),
    })),
    tileLayer: vi.fn(() => chainable),
    layerGroup: vi.fn(() => chainable),
    marker: vi.fn(() => chainable),
    divIcon: vi.fn((options) => options),
  };
}

/**
 * Start the app in demo mode on a fresh page, with the network answering.
 * @returns {Promise<import("vitest").Mock>} - the fetch mock, once the events show
 */
async function startApp() {
  document.documentElement.innerHTML = PAGE_HTML.replace(
    /<script[^>]*><\/script>/,
    "",
  );
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("L", fakeLeaflet());
  const fetchMock = vi.fn(async (url) =>
    jsonResponse(
      backendAnswer(url) ?? { error: "nf" },
      backendAnswer(url) ? 200 : 404,
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  await start({ config: await testConfig(), createOAuthProvider: () => null });
  await flush();
  await flush();
  return fetchMock;
}

/**
 * The header button with a given label.
 * @param {string} label - e.g. "Create event"
 * @returns {HTMLButtonElement|undefined} - the button
 */
const headerButton = (label) =>
  [...document.querySelectorAll("#account button")].find(
    (button) => button.textContent === label,
  );

/** The text of every toast on screen. */
const toastText = () => document.querySelector("#toasts").textContent;

/**
 * Tell the page the browser went offline or came back online.
 * @param {"offline"|"online"} eventName - the window event to fire
 * @returns {Promise<void>} - resolves once the page reacted
 */
async function fireConnectivityEvent(eventName) {
  window.dispatchEvent(new Event(eventName));
  await flush();
}

describe("app offline (#30)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the banner and dims the write buttons while offline, and hides it once back", async () => {
    await startApp();
    const banner = document.querySelector("#offline-banner");
    expect(banner.hidden).toBe(true);

    await fireConnectivityEvent("offline");
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain(OFFLINE_BANNER_MESSAGE);
    expect(document.documentElement.dataset.connection).toBe(
      PAGE_CONNECTION_STATES.offline,
    );

    await fireConnectivityEvent("online");
    expect(banner.hidden).toBe(true);
    expect(document.documentElement.dataset.connection).toBe(
      PAGE_CONNECTION_STATES.online,
    );
  });

  it("explains, instead of opening the form, when Create event is pressed offline", async () => {
    await startApp();
    await fireConnectivityEvent("offline");
    headerButton("Create event").click();
    await flush();
    expect(toastText()).toContain(CONNECTION_REQUIRED_MESSAGES.postEvent);
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("explains, instead of writing, when Subscribe is pressed offline", async () => {
    const fetchMock = await startApp();
    await fireConnectivityEvent("offline");
    const requestsBefore = fetchMock.mock.calls.length;
    document.querySelector("#list [data-action=subscribe]").click();
    await flush();
    expect(toastText()).toContain(CONNECTION_REQUIRED_MESSAGES.subscribe);
    expect(fetchMock.mock.calls.length).toBe(requestsBefore);
  });

  it("explains New group offline too", async () => {
    await startApp();
    await fireConnectivityEvent("offline");
    headerButton("New group").click();
    await flush();
    expect(toastText()).toContain(CONNECTION_REQUIRED_MESSAGES.createGroup);
  });
});
