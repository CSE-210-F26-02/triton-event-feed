import { beforeEach, describe, expect, it, vi } from "vitest";
import { LAYOUT_VIEW, createRouteLayout } from "../src/routeLayout.js";

const EVENT_URI = "at://did:plc:abc/app.communitymap.event/3kabc";
const GROUP_URI = "at://did:plc:abc/app.communitymap.group/3kgroup";

/**
 * Fake panes and a fresh page with the four panels.
 * @returns {{detail: object, groupPage: object, subscriptionsPage: object,
 *   onListShown: Function}} - mocks
 */
function fakePanes() {
  return {
    detail: { open: vi.fn().mockResolvedValue(), close: vi.fn() },
    groupPage: { open: vi.fn().mockResolvedValue(), close: vi.fn() },
    subscriptionsPage: { open: vi.fn().mockResolvedValue(), close: vi.fn() },
    onListShown: vi.fn(),
  };
}

const hiddenPanels = () =>
  ["#panel-map", "#panel-detail", "#panel-group", "#panel-subscriptions"].map(
    (selector) => document.querySelector(selector).hidden,
  );

describe("routeLayout", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div class="events-layout">
      <div id="panel-map"></div><div id="panel-detail"></div>
      <div id="panel-group"></div><div id="panel-subscriptions"></div></div>`;
  });

  it("shows the detail pane and opens the event for an event route", () => {
    const panes = fakePanes();
    createRouteLayout(panes).apply({ view: "event", uri: EVENT_URI });
    expect(hiddenPanels()).toEqual([true, false, true, true]);
    expect(document.querySelector(".events-layout").dataset.view).toBe(
      LAYOUT_VIEW.event,
    );
    expect(panes.detail.open).toHaveBeenCalledWith(EVENT_URI);
    expect(panes.subscriptionsPage.close).toHaveBeenCalled();
    expect(panes.groupPage.close).toHaveBeenCalled();
    expect(panes.onListShown).not.toHaveBeenCalled();
  });

  it("shows a group's page and opens the group for a group route", () => {
    const panes = fakePanes();
    createRouteLayout(panes).apply({ view: "group", uri: GROUP_URI });
    expect(hiddenPanels()).toEqual([true, true, false, true]);
    expect(document.querySelector(".events-layout").dataset.view).toBe(
      LAYOUT_VIEW.group,
    );
    expect(panes.groupPage.open).toHaveBeenCalledWith(GROUP_URI);
    expect(panes.detail.close).toHaveBeenCalled();
    expect(panes.subscriptionsPage.close).toHaveBeenCalled();
    expect(panes.onListShown).not.toHaveBeenCalled();
  });

  it("shows My subscriptions and closes the detail pane", () => {
    const panes = fakePanes();
    createRouteLayout(panes).apply({ view: "subscriptions" });
    expect(hiddenPanels()).toEqual([true, true, true, false]);
    expect(panes.subscriptionsPage.open).toHaveBeenCalled();
    expect(panes.detail.close).toHaveBeenCalled();
  });

  it("shows the map and redraws for the list route and unknown routes", () => {
    for (const route of [{ view: "list" }, { view: "nonsense" }, null]) {
      const panes = fakePanes();
      createRouteLayout(panes).apply(route);
      expect(hiddenPanels()).toEqual([false, true, true, true]);
      expect(panes.onListShown).toHaveBeenCalledOnce();
    }
  });
});
