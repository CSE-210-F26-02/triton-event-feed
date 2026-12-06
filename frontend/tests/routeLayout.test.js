import { beforeEach, describe, expect, it, vi } from "vitest";
import { LAYOUT_VIEW, createRouteLayout } from "../src/routeLayout.js";

const EVENT_URI = "at://did:plc:abc/app.communitymap.event/3kabc";
const GROUP_URI = "at://did:plc:abc/app.communitymap.group/3kgroup";

/**
 * Fake panes and callbacks.
 * @returns {{detail: object, groupPage: object, subscriptionsPage: object,
 *   onListShown: Function, onEventShown: Function}} - mocks
 */
function fakePanes() {
  return {
    detail: { open: vi.fn().mockResolvedValue(), close: vi.fn() },
    groupPage: { open: vi.fn().mockResolvedValue(), close: vi.fn() },
    subscriptionsPage: { open: vi.fn().mockResolvedValue(), close: vi.fn() },
    onListShown: vi.fn(),
    onEventShown: vi.fn(),
  };
}

/** The panes this module shows and hides, in page order. */
const PANES = [
  "#list",
  "#panel-detail",
  "#panel-map",
  "#panel-group",
  "#panel-subscriptions",
];

const hiddenPanes = () =>
  PANES.map((selector) => document.querySelector(selector).hidden);

describe("routeLayout", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div class="events-layout">
      <section id="panel-list"><h2 id="events-heading" tabindex="-1">Events</h2>
        <div id="panel-detail"></div>
        <div id="list"><article class="card" data-uri="${EVENT_URI}">
          <h3 class="card__title"><button type="button">Taco</button></h3>
        </article></div></section>
      <div id="panel-map"></div><div id="panel-group"></div>
      <div id="panel-subscriptions"></div></div>`;
  });

  it("shows the event's details in the list's place, beside the map", () => {
    const panes = fakePanes();
    createRouteLayout(panes).apply({ view: "event", uri: EVENT_URI });
    expect(hiddenPanes()).toEqual([true, false, false, true, true]);
    expect(document.querySelector(".events-layout").dataset.view).toBe(
      LAYOUT_VIEW.event,
    );
    expect(panes.detail.open).toHaveBeenCalledWith(EVENT_URI);
    expect(panes.onEventShown).toHaveBeenCalledWith(EVENT_URI);
    expect(panes.subscriptionsPage.close).toHaveBeenCalled();
    expect(panes.groupPage.close).toHaveBeenCalled();
    expect(panes.onListShown).not.toHaveBeenCalled();
  });

  it("shows a group's page and opens the group for a group route", () => {
    const panes = fakePanes();
    createRouteLayout(panes).apply({ view: "group", uri: GROUP_URI });
    expect(hiddenPanes()).toEqual([false, true, true, false, true]);
    expect(document.querySelector(".events-layout").dataset.view).toBe(
      LAYOUT_VIEW.group,
    );
    expect(panes.groupPage.open).toHaveBeenCalledWith(GROUP_URI);
    expect(panes.detail.close).toHaveBeenCalled();
    expect(panes.subscriptionsPage.close).toHaveBeenCalled();
    expect(panes.onListShown).not.toHaveBeenCalled();
  });

  it("shows My subscriptions in the map's place and closes the detail pane", () => {
    const panes = fakePanes();
    createRouteLayout(panes).apply({ view: "subscriptions" });
    expect(hiddenPanes()).toEqual([false, true, true, true, false]);
    expect(panes.subscriptionsPage.open).toHaveBeenCalled();
    expect(panes.detail.close).toHaveBeenCalled();
  });

  it("shows the list and the map, and redraws, for the list route and unknown routes", () => {
    for (const route of [{ view: "list" }, { view: "nonsense" }, null]) {
      const panes = fakePanes();
      createRouteLayout(panes).apply(route);
      expect(hiddenPanes()).toEqual([false, true, false, true, true]);
      expect(panes.onListShown).toHaveBeenCalledExactlyOnceWith(null);
    }
  });

  it("puts the list back and focuses the closed event's card on Back", () => {
    const panes = fakePanes();
    const layout = createRouteLayout(panes);
    const list = document.querySelector("#list");
    layout.apply({ view: "list" });
    list.scrollTop = 120;
    layout.apply({ view: "event", uri: EVENT_URI });
    list.scrollTop = 0; // a hidden box loses its scroll position
    layout.apply({ view: "list" });
    expect(panes.onListShown).toHaveBeenLastCalledWith(EVENT_URI);
    expect(list.scrollTop).toBe(120);
    expect(document.activeElement).toBe(
      document.querySelector(".card__title button"),
    );
  });

  it("focuses the Events heading when the closed event is not listed", () => {
    const panes = fakePanes();
    const layout = createRouteLayout(panes);
    layout.apply({ view: "event", uri: "at://did:plc:abc/other/1" });
    layout.apply({ view: "list" });
    expect(document.activeElement).toBe(
      document.querySelector("#events-heading"),
    );
  });

  it("puts the list back, without moving focus, after My subscriptions", () => {
    const panes = fakePanes();
    const layout = createRouteLayout(panes);
    const list = document.querySelector("#list");
    layout.apply({ view: "list" });
    list.scrollTop = 80;
    layout.apply({ view: "subscriptions" });
    list.scrollTop = 0;
    layout.apply({ view: "list" });
    expect(list.scrollTop).toBe(80);
    expect(panes.onListShown).toHaveBeenLastCalledWith(null);
    expect(document.activeElement).toBe(document.body);
  });

  it("reports the event opened before My subscriptions when the list comes back", () => {
    // The map is still on that event's pin, so it must go back to all the pins.
    const panes = fakePanes();
    const layout = createRouteLayout(panes);
    layout.apply({ view: "list" });
    layout.apply({ view: "event", uri: EVENT_URI });
    layout.apply({ view: "subscriptions" });
    layout.apply({ view: "list" });
    expect(panes.onListShown).toHaveBeenLastCalledWith(EVENT_URI);
    layout.apply({ view: "subscriptions" });
    layout.apply({ view: "list" });
    expect(panes.onListShown).toHaveBeenLastCalledWith(null);
  });
});
