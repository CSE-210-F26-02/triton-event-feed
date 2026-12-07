/**
 * src/appRenderer.js: every view is redrawn from the state. These tests cover what the
 * renderer passes on; each view's own drawing is tested in its own file.
 */
import { describe, expect, it, vi } from "vitest";
import { createAppRenderer } from "../src/appRenderer.js";
import { createInitialAppState } from "../src/appState.js";
import { createStore } from "../src/store.js";
import { PAGE_CONNECTION_STATES } from "../src/views/connectionRequired.js";

/**
 * Stand-ins for every view the renderer draws.
 * @returns {import('../src/appRenderer.js').RenderedViews} - views with mock methods
 */
const fakeViews = () => ({
  filterBar: { render: vi.fn() },
  datePicker: { render: vi.fn() },
  quickPicks: { render: vi.fn() },
  listView: { render: vi.fn() },
  map: { show: vi.fn(async () => {}) },
  mainMapToggle: { render: vi.fn() },
  detail: { refreshActions: vi.fn() },
  groupPage: { refresh: vi.fn() },
  subscriptionsPage: { refresh: vi.fn(async () => {}) },
  offlineBanner: { render: vi.fn() },
});

/**
 * A renderer over a real store, fake views and its own page root.
 * @param {{online?: boolean}} [startingConditions] - whether the app starts online
 * @returns {{render: () => void, store: object, views: object,
 *   pageRoot: HTMLElement}} - the renderer and what it draws into
 */
function rendererFor({ online = true } = {}) {
  const store = createStore(createInitialAppState({ online }));
  const views = fakeViews();
  const pageRoot = document.createElement("html");
  const render = createAppRenderer({
    store,
    events: { visibleEvents: () => [], changeFilters: vi.fn() },
    views,
    openEvent: vi.fn(),
    openGroup: vi.fn(),
    toggleSubscribe: vi.fn(),
    pageRoot,
  });
  return { render, store, views, pageRoot };
}

describe("createAppRenderer: the connection (#30)", () => {
  it("shows the offline banner and marks the page offline while offline", () => {
    const { render, views, pageRoot } = rendererFor({ online: false });
    render();
    expect(views.offlineBanner.render).toHaveBeenCalledWith(false);
    expect(pageRoot.dataset.connection).toBe(PAGE_CONNECTION_STATES.offline);
    expect(views.listView.render).toHaveBeenCalledWith(
      expect.objectContaining({ offline: true }),
    );
  });

  it("hides the banner and marks the page online once back online", () => {
    const { render, store, views, pageRoot } = rendererFor({ online: false });
    render();
    store.set({ online: true });
    render();
    expect(views.offlineBanner.render).toHaveBeenLastCalledWith(true);
    expect(pageRoot.dataset.connection).toBe(PAGE_CONNECTION_STATES.online);
    expect(views.listView.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ offline: false }),
    );
  });
});

describe("createAppRenderer: the other views", () => {
  it("redraws every view from the state", () => {
    const { render, views } = rendererFor();
    render();
    expect(views.filterBar.render).toHaveBeenCalledOnce();
    expect(views.datePicker.render).toHaveBeenCalledWith(null);
    expect(views.quickPicks.render).toHaveBeenCalledWith(null);
    expect(views.map.show).toHaveBeenCalledWith([]);
    expect(views.detail.refreshActions).toHaveBeenCalledOnce();
    expect(views.groupPage.refresh).toHaveBeenCalledOnce();
    expect(views.subscriptionsPage.refresh).toHaveBeenCalledOnce();
    expect(views.mainMapToggle.render).toHaveBeenCalledWith(true);
  });
});

describe("createAppRenderer: the main map toggle", () => {
  it("skips updating the main map while disabled, and updates it once re-enabled", () => {
    const { render, store, views } = rendererFor();
    store.set({ mainMapEnabled: false });
    render();
    expect(views.mainMapToggle.render).toHaveBeenCalledWith(false);
    expect(views.map.show).not.toHaveBeenCalled();
    expect(views.detail.refreshActions).toHaveBeenCalledOnce();

    store.set({ mainMapEnabled: true });
    render();
    expect(views.mainMapToggle.render).toHaveBeenLastCalledWith(true);
    expect(views.map.show).toHaveBeenCalledWith([]);
  });
});
