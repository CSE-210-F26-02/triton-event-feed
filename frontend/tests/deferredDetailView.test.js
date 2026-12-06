/**
 * src/views/detail/deferredDetailView.js: the event detail pane's stand-in. Opening an
 * event loads the real pane (showing "Loading event…" meanwhile); closing it or
 * redrawing its buttons never does; a failed load shows "Could not load" with Try
 * again; an outdated load never shows its event. The real pane is in detailView.test.js.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferredDetailView } from "../src/views/detail/deferredDetailView.js";
import { DETAIL_TITLE_ID } from "../src/views/detail/detailPages.js";

const FIRST_EVENT_URI = "at://did:plc:host/app.communitymap.event/3first";
const SECOND_EVENT_URI = "at://did:plc:host/app.communitymap.event/3second";

const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/**
 * A fake real detail view, recording what it was asked to show.
 * @returns {object} - open/close/refreshActions spies and a currentUri
 */
function fakeRealView() {
  const realView = {
    currentUri: null,
    open: vi.fn(async (uri) => {
      realView.currentUri = uri;
    }),
    close: vi.fn(() => {
      realView.currentUri = null;
    }),
    refreshActions: vi.fn(),
  };
  return realView;
}

/**
 * A stand-in whose real view loads when the test says so.
 * @returns {object} - the stand-in, its pane, the fake view and load controls
 */
function setup() {
  const root = document.createElement("section");
  document.body.append(root);
  const realView = fakeRealView();
  const pendingLoads = [];
  const loadDetailView = vi.fn(
    () =>
      new Promise((resolveLoad, rejectLoad) =>
        pendingLoads.push({ resolveLoad, rejectLoad }),
      ),
  );
  const options = {
    root,
    loadDetailView,
    onClose: vi.fn(),
    onLoadFailed: vi.fn(),
  };
  const detail = createDeferredDetailView(options);
  // The lazy loader starts the load on a microtask, so let it start first.
  const finishLoad = async () => {
    await flush();
    pendingLoads.at(-1).resolveLoad(realView);
    await flush();
  };
  const failLoad = async (error) => {
    await flush();
    pendingLoads.at(-1).rejectLoad(error);
    await flush();
  };
  return { detail, root, realView, options, finishLoad, failLoad };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("createDeferredDetailView", () => {
  it("shows a focused loading notice, then the event once the pane has loaded", async () => {
    const { detail, root, realView, finishLoad } = setup();
    const opening = detail.open(FIRST_EVENT_URI);
    const notice = root.querySelector(`#${DETAIL_TITLE_ID}`);
    expect(notice.textContent).toBe("Loading event…");
    expect(document.activeElement).toBe(notice);
    expect(detail.currentUri).toBe(FIRST_EVENT_URI);
    await finishLoad();
    await opening;
    expect(realView.open).toHaveBeenCalledWith(FIRST_EVENT_URI);
    expect(detail.currentUri).toBe(FIRST_EVENT_URI);
  });

  it("opens later events on the loaded pane directly", async () => {
    const { detail, realView, options, finishLoad } = setup();
    detail.open(FIRST_EVENT_URI);
    await finishLoad();
    await detail.open(SECOND_EVENT_URI);
    expect(options.loadDetailView).toHaveBeenCalledOnce();
    expect(realView.open).toHaveBeenLastCalledWith(SECOND_EVENT_URI);
  });

  it("does not load the pane to close it or redraw its buttons", () => {
    const { detail, root, options } = setup();
    root.append(document.createElement("p"));
    detail.close();
    detail.refreshActions();
    expect(options.loadDetailView).not.toHaveBeenCalled();
    expect(root.childElementCount).toBe(0);
    expect(detail.currentUri).toBeNull();
  });

  it("forwards close and refreshActions once the pane has loaded", async () => {
    const { detail, realView, finishLoad } = setup();
    detail.open(FIRST_EVENT_URI);
    await finishLoad();
    detail.refreshActions();
    detail.close();
    expect(realView.refreshActions).toHaveBeenCalledOnce();
    expect(realView.close).toHaveBeenCalledOnce();
    expect(detail.currentUri).toBeNull();
  });

  it("does not show an event that was closed while the pane loaded", async () => {
    const { detail, root, realView, finishLoad } = setup();
    detail.open(FIRST_EVENT_URI);
    detail.close();
    expect(root.childElementCount).toBe(0);
    await finishLoad();
    expect(realView.open).not.toHaveBeenCalled();
    expect(detail.currentUri).toBeNull();
  });

  it("shows only the last event opened while the pane loaded", async () => {
    const { detail, realView, finishLoad } = setup();
    detail.open(FIRST_EVENT_URI);
    detail.open(SECOND_EVENT_URI);
    expect(detail.currentUri).toBe(SECOND_EVENT_URI);
    await finishLoad();
    expect(realView.open.mock.calls).toEqual([[SECOND_EVENT_URI]]);
  });

  it("shows Could not load with Try again when the pane cannot load", async () => {
    const { detail, root, realView, options, failLoad, finishLoad } = setup();
    const offline = new Error("offline");
    detail.open(FIRST_EVENT_URI);
    await failLoad(offline);
    expect(options.onLoadFailed).toHaveBeenCalledWith(offline);
    const title = root.querySelector(`#${DETAIL_TITLE_ID}`);
    expect(title.textContent).toBe("Could not load this event");
    expect(document.activeElement).toBe(title);
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "← Back to map")
      .click();
    expect(options.onClose).toHaveBeenCalledOnce();
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Try again")
      .click();
    await finishLoad();
    expect(options.loadDetailView).toHaveBeenCalledTimes(2);
    expect(realView.open).toHaveBeenCalledWith(FIRST_EVENT_URI);
  });

  it("does not report a failed load for an event no longer wanted", async () => {
    const { detail, root, options, failLoad } = setup();
    detail.open(FIRST_EVENT_URI);
    detail.close();
    await failLoad(new Error("offline"));
    expect(options.onLoadFailed).not.toHaveBeenCalled();
    expect(root.childElementCount).toBe(0);
  });

  it("preloads the pane without opening anything, and never rejects", async () => {
    const { detail, realView, options, finishLoad, failLoad } = setup();
    const failedPreload = detail.preload();
    await failLoad(new Error("offline"));
    await expect(failedPreload).resolves.toBeUndefined();
    const preload = detail.preload();
    await finishLoad();
    await expect(preload).resolves.toBeUndefined();
    await detail.open(FIRST_EVENT_URI);
    expect(options.loadDetailView).toHaveBeenCalledTimes(2);
    expect(realView.open).toHaveBeenCalledWith(FIRST_EVENT_URI);
  });

  it("refuses missing or wrong options", () => {
    const { options } = setup();
    expect(() => createDeferredDetailView({ ...options, root: null })).toThrow(
      "needs the pane element",
    );
    for (const name of ["loadDetailView", "onClose", "onLoadFailed"])
      expect(() =>
        createDeferredDetailView({ ...options, [name]: undefined }),
      ).toThrow(`needs an ${name} function`);
  });
});
