/**
 * App-level group flows (#17), run against the real app in ?mock mode (the in-browser
 * mock AppView, stubs/mockApi.js, and demo posting): opening a group's page from an
 * event, creating a group, and choosing one of your groups for an event.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GROUP_PAGE_TEXT } from "../src/views/group/groupPageView.js";
import { memoryStorage, testConfig, testMockConfig } from "./helpers.js";

const { start } = await import("../src/app.js");

const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/** The mock ACM group's page, and the event of it (stubs/mockEventDefinitions.js). */
const ACM_GROUP_HASH = "#/group/did:plc:mockacm0000000/acm-at-ucsd";
const HACK_NIGHT_HASH = "#/event/did:plc:mockacm0000000/mock-hackathon";

const findElement = (selector) => document.querySelector(selector);
const groupTitle = () => findElement("#panel-group h2")?.textContent;

/** Leaflet stand-in (the map view needs window.L). */
function fakeLeaflet() {
  const fakeLayer = () => ({
    addTo() {
      return this;
    },
    bindPopup() {
      return this;
    },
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
  return {
    map: vi.fn(fakeLayer),
    tileLayer: vi.fn(fakeLayer),
    layerGroup: vi.fn(fakeLayer),
    marker: vi.fn(fakeLayer),
  };
}

/**
 * Boot the app in ?mock mode at `hash`.
 * @param {string} [hash] - the route to start on
 * @returns {Promise<void>} - resolves once the first events are listed
 */
async function bootMockApp(hash = "") {
  history.replaceState(null, "", `/?mock${hash}`);
  document.documentElement.innerHTML = html.replace(
    /<script[^>]*><\/script>/,
    "",
  );
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("L", fakeLeaflet());
  await start({
    config: await testConfig(),
    mockConfig: await testMockConfig(),
  });
  await flush();
  await flush();
}

/**
 * Press a header button by its text.
 * @param {string} label - the button's text
 * @returns {void}
 */
const pressHeaderButton = (label) =>
  [...document.querySelectorAll("#account button")]
    .find((button) => button.textContent === label)
    .click();

/**
 * Wait for a dialog's form to load (dialogs are created on first use).
 * @param {string} inputSelector - a field of the wanted form
 * @returns {Promise<HTMLFormElement>} - the form
 */
const waitForForm = (inputSelector) =>
  vi.waitFor(() => {
    const input = findElement(`dialog[open] ${inputSelector}`);
    if (!input) throw new Error("the dialog is still loading");
    return input.closest("form");
  });

describe("groups in the app (#17, ?mock)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a card's group name opens the group's page, and All events returns", async () => {
    await bootMockApp();
    await vi.waitFor(() =>
      expect(findElement("#list .group-link")).not.toBeNull(),
    );
    [...document.querySelectorAll("#list .group-link")]
      .find((link) => link.textContent === "ACM at UCSD")
      .click();
    await vi.waitFor(() => expect(location.hash).toBe(ACM_GROUP_HASH));
    await vi.waitFor(() => expect(groupTitle()).toBe("ACM at UCSD"));
    expect(findElement("#panel-group").hidden).toBe(false);
    expect(findElement("#panel-map").hidden).toBe(true);
    await vi.waitFor(() =>
      expect(findElement("#panel-group .card h3").textContent).toBe(
        "ACM Fall Hack Night",
      ),
    );
    findElement("#panel-group .detail__toolbar button").click();
    await vi.waitFor(() => expect(location.hash).toBe(""));
    expect(findElement("#panel-group").hidden).toBe(true);
  });

  it("the detail pane's group name opens the group's page", async () => {
    await bootMockApp(HACK_NIGHT_HASH);
    const groupLink = await vi.waitFor(() => {
      const link = findElement("#panel-detail .group-link");
      if (!link) throw new Error("the event is still loading");
      return link;
    });
    groupLink.click();
    await vi.waitFor(() => expect(groupTitle()).toBe("ACM at UCSD"));
  });

  it("an unknown group's page says it was not found", async () => {
    await bootMockApp("#/group/did:plc:nobody/nothing");
    await vi.waitFor(() => expect(groupTitle()).toBe(GROUP_PAGE_TEXT.missing));
  });

  it("New group creates a group and opens its page", async () => {
    await bootMockApp();
    pressHeaderButton("New group");
    const form = await waitForForm("#group-form-name");
    form.elements.name.value = "UCSD Hiking Club";
    form.elements.description.value = "Weekly hikes.";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(groupTitle()).toBe("UCSD Hiking Club"));
    expect(location.hash).toMatch(/^#\/group\/did:plc:demo-/);
    expect(findElement("#toasts").textContent).toContain(
      "Created group “UCSD Hiking Club”.",
    );
  });

  it("the compose form offers the demo account's own groups", async () => {
    await bootMockApp();
    pressHeaderButton("Create event");
    const form = await waitForForm("#compose-group");
    await vi.waitFor(() =>
      expect(
        [...form.elements.group.options].map((option) => option.textContent),
      ).toEqual(["None", "Triton Eats"]),
    );
  });
});
