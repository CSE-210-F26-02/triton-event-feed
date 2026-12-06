/**
 * The group page's stand-in (src/views/group/deferredGroupPageView.js): the page's code
 * loads on first open, a load that finishes too late shows nothing, and just-created
 * groups are kept for the page.
 */
import { describe, expect, it, vi } from "vitest";
import {
  addCreatedGroups,
  createDeferredGroupPageView,
  createdGroupView,
} from "../src/views/group/deferredGroupPageView.js";

const GROUP_URI = "at://did:plc:abc/app.communitymap.group/3kgroup";
const OTHER_GROUP_URI = "at://did:plc:abc/app.communitymap.group/3kother";

/**
 * A fake real view.
 * @returns {object} - the view, with spies
 */
const fakeView = () => ({
  open: vi.fn(async () => {}),
  close: vi.fn(),
  refresh: vi.fn(),
  currentUri: GROUP_URI,
});

/**
 * A stand-in whose load waits until `finishLoad` is called.
 * @param {object} [view] - the real view the load returns
 * @returns {{standIn: object, finishLoad: Function, failLoad: Function,
 *   loadGroupPageView: Function, onLoadFailed: Function, root: HTMLElement}} - the
 *   stand-in and its controls
 */
function controlledStandIn(view = fakeView()) {
  let finishLoad;
  let failLoad;
  const loadGroupPageView = vi.fn(
    () =>
      new Promise((resolveLoad, rejectLoad) => {
        finishLoad = () => resolveLoad(view);
        failLoad = () => rejectLoad(new Error("offline"));
      }),
  );
  const onLoadFailed = vi.fn();
  const root = document.createElement("section");
  const standIn = createDeferredGroupPageView({
    root,
    loadGroupPageView,
    onLoadFailed,
  });
  return {
    standIn,
    root,
    view,
    loadGroupPageView,
    onLoadFailed,
    finishLoad: async () => {
      await vi.waitFor(() => expect(loadGroupPageView).toHaveBeenCalled());
      finishLoad();
    },
    failLoad: async () => {
      await vi.waitFor(() => expect(loadGroupPageView).toHaveBeenCalled());
      failLoad();
    },
  };
}

describe("deferred group page", () => {
  it("loads the page on first open, with the just-created groups, then opens the group", async () => {
    const controls = controlledStandIn();
    const createdGroup = { uri: GROUP_URI, name: "Hikers" };
    controls.standIn.rememberCreatedGroup(createdGroup);
    const opening = controls.standIn.open(GROUP_URI);
    expect(controls.standIn.currentUri).toBe(GROUP_URI);
    await controls.finishLoad();
    await opening;
    const [createdGroups] = controls.loadGroupPageView.mock.calls[0];
    expect(createdGroups.get(GROUP_URI)).toBe(createdGroup);
    expect(controls.view.open).toHaveBeenCalledWith(GROUP_URI);
    controls.standIn.refresh();
    expect(controls.view.refresh).toHaveBeenCalled();
    controls.standIn.close();
    expect(controls.view.close).toHaveBeenCalled();
  });

  it("does not load on close or refresh, and clears the pane", () => {
    const controls = controlledStandIn();
    controls.root.append(document.createElement("p"));
    controls.standIn.close();
    controls.standIn.refresh();
    expect(controls.loadGroupPageView).not.toHaveBeenCalled();
    expect(controls.root.children).toHaveLength(0);
    expect(controls.standIn.currentUri).toBeNull();
  });

  it("shows only the last group opened while loading, and nothing after a close", async () => {
    const controls = controlledStandIn();
    const first = controls.standIn.open(GROUP_URI);
    const second = controls.standIn.open(OTHER_GROUP_URI);
    await controls.finishLoad();
    await Promise.all([first, second]);
    expect(controls.view.open.mock.calls).toEqual([[OTHER_GROUP_URI]]);

    const closedControls = controlledStandIn();
    const opening = closedControls.standIn.open(GROUP_URI);
    closedControls.standIn.close();
    await closedControls.finishLoad();
    await opening;
    expect(closedControls.view.open).not.toHaveBeenCalled();
  });

  it("reports a failed load once, and tries again on the next open", async () => {
    const controls = controlledStandIn();
    const opening = controls.standIn.open(GROUP_URI);
    await controls.failLoad();
    await opening;
    expect(controls.onLoadFailed).toHaveBeenCalledOnce();
    const retry = controls.standIn.open(GROUP_URI);
    await controls.finishLoad();
    await retry;
    expect(controls.loadGroupPageView).toHaveBeenCalledTimes(2);
    expect(controls.view.open).toHaveBeenCalledWith(GROUP_URI);
  });

  it("stays quiet about a failed load that was already replaced by a close", async () => {
    const controls = controlledStandIn();
    const opening = controls.standIn.open(GROUP_URI);
    controls.standIn.close();
    await controls.failLoad();
    await opening;
    expect(controls.onLoadFailed).not.toHaveBeenCalled();
  });

  it("refuses missing options", () => {
    const root = document.createElement("section");
    expect(() =>
      createDeferredGroupPageView({
        root: null,
        loadGroupPageView: vi.fn(),
        onLoadFailed: vi.fn(),
      }),
    ).toThrow(TypeError);
    expect(() =>
      createDeferredGroupPageView({ root, loadGroupPageView: vi.fn() }),
    ).toThrow(TypeError);
  });
});

describe("just-created groups", () => {
  it("lists one account's just-created groups", () => {
    const { standIn } = controlledStandIn();
    standIn.rememberCreatedGroup({ uri: GROUP_URI, authorDid: "did:plc:abc" });
    standIn.rememberCreatedGroup({
      uri: OTHER_GROUP_URI,
      authorDid: "did:plc:x",
    });
    expect(standIn.createdGroupsBy("did:plc:abc")).toEqual([
      { uri: GROUP_URI, authorDid: "did:plc:abc" },
    ]);
  });

  it("adds just-created groups the AppView does not list yet, once each", () => {
    const indexed = { uri: GROUP_URI, name: "Indexed" };
    const created = [
      { uri: GROUP_URI, name: "Just created" },
      { uri: OTHER_GROUP_URI, name: "Other" },
    ];
    expect(addCreatedGroups([indexed], created)).toEqual([indexed, created[1]]);
    expect(addCreatedGroups(null, created)).toEqual(created);
  });
});

describe("createdGroupView", () => {
  it("describes a just-saved group as its writer", () => {
    const created = {
      uri: GROUP_URI,
      cid: "bafygroup",
      record: { name: "Hikers", createdAt: "2026-11-26T18:00:00.000Z" },
    };
    expect(createdGroupView(created, { did: "did:plc:abc" })).toEqual({
      uri: GROUP_URI,
      cid: "bafygroup",
      authorDid: "did:plc:abc",
      authorHandle: null,
      name: "Hikers",
      description: "",
      createdAt: "2026-11-26T18:00:00.000Z",
      eventCount: 0,
    });
    expect(
      createdGroupView(
        { ...created, cid: undefined },
        { did: "did:plc:abc", handle: "alice.test" },
      ),
    ).toMatchObject({ cid: null, authorHandle: "alice.test" });
  });
});
