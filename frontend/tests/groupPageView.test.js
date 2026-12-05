/**
 * A group's page (src/views/group/groupPageView.js, #17): its header, its upcoming
 * events, the loading and failure states, and the copy of a just-created group shown
 * until the AppView has indexed it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GROUP_PAGE_TEXT,
  GROUP_STATUS,
  createGroupPageView,
  createdByText,
  loadGroup,
  loadGroupEvents,
  withCreatedGroup,
} from "../src/views/group/groupPageView.js";
import { sampleEvent } from "./helpers.js";

const GROUP_URI = "at://did:plc:abc/app.communitymap.group/triton-eats";
/** A time before sampleEvent() starts, so it is upcoming. */
const BEFORE_EVENT = new Date("2026-11-01T00:00:00Z");
/** A time after sampleEvent() ended. */
const AFTER_EVENT = new Date("2026-12-31T00:00:00Z");

/** A group as GET /api/group returns it. */
const GROUP_VIEW = Object.freeze({
  uri: GROUP_URI,
  cid: "bafygroup",
  authorDid: "did:plc:abc",
  authorHandle: "alice.test",
  name: "Triton Eats",
  description: "Free food around campus.",
  createdAt: "2026-11-01T00:00:00.000Z",
  eventCount: 1,
});

/** Let pending promises settle. */
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/**
 * An API error like api.js throws.
 * @param {number} status - the HTTP status
 * @returns {Error} - the error
 */
const apiError = (status) => Object.assign(new Error("failed"), { status });

/**
 * The page's dependencies, with a fake API that knows GROUP_VIEW and one event.
 * @param {object} [overrides] - dependencies to replace
 * @returns {object} - the dependencies
 */
const pageDependencies = (overrides = {}) => ({
  api: {
    getGroup: vi.fn(async () => ({ data: GROUP_VIEW })),
    listEvents: vi.fn(async () => ({ data: { events: [sampleEvent()] } })),
  },
  getSubscribed: () => new Set(),
  onClose: vi.fn(),
  onOpen: vi.fn(),
  onTagClick: vi.fn(),
  onToggleSubscribe: vi.fn(),
  now: () => BEFORE_EVENT,
  ...overrides,
});

/**
 * Open a group page on a fresh root.
 * @param {object} [overrides] - dependencies to replace
 * @returns {Promise<{root: HTMLElement, page: object, dependencies: object}>} - the page
 */
async function openPage(overrides) {
  const root = document.createElement("section");
  document.body.replaceChildren(root);
  const dependencies = pageDependencies(overrides);
  const page = createGroupPageView(root, dependencies);
  await page.open(GROUP_URI);
  return { root, page, dependencies };
}

const titleOf = (root) => root.querySelector("h2").textContent;

describe("group page", () => {
  beforeEach(() => document.body.replaceChildren());

  it("shows the group's name, description and creator, and its upcoming events", async () => {
    const { root, page, dependencies } = await openPage();
    expect(titleOf(root)).toBe("Triton Eats");
    expect(root.textContent).toContain("Free food around campus.");
    expect(root.textContent).toContain("Created by @alice.test");
    expect(root.querySelectorAll("article.card")).toHaveLength(1);
    expect(dependencies.api.listEvents).toHaveBeenCalledWith({
      group: GROUP_URI,
    });
    expect(page.isOpen).toBe(true);
    expect(page.currentUri).toBe(GROUP_URI);
  });

  it("wires the back button, the cards and their tags", async () => {
    const { root, dependencies } = await openPage();
    root.querySelector(".detail__toolbar button").click();
    expect(dependencies.onClose).toHaveBeenCalled();
    root.querySelector(".card__title button").click();
    expect(dependencies.onOpen).toHaveBeenCalledWith(sampleEvent().uri);
    root.querySelector(".chip").click();
    expect(dependencies.onTagClick).toHaveBeenCalledWith("food");
  });

  it("leaves out ended events and says when none are left", async () => {
    const { root } = await openPage({ now: () => AFTER_EVENT });
    expect(root.querySelector("article.card")).toBeNull();
    expect(root.querySelector(".empty").textContent).toBe(
      GROUP_PAGE_TEXT.noEvents,
    );
  });

  it("says when the group does not exist, without loading events", async () => {
    const getGroup = vi.fn(async () => {
      throw apiError(404);
    });
    const listEvents = vi.fn();
    const { root } = await openPage({ api: { getGroup, listEvents } });
    expect(titleOf(root)).toBe(GROUP_PAGE_TEXT.missing);
    expect(listEvents).not.toHaveBeenCalled();
  });

  it("says when the group could not be loaded", async () => {
    const getGroup = async () => {
      throw apiError(0);
    };
    const { root } = await openPage({
      api: { getGroup, listEvents: vi.fn() },
    });
    expect(titleOf(root)).toBe(GROUP_PAGE_TEXT.failed);
  });

  it("says when the group's events could not be loaded", async () => {
    const listEvents = async () => {
      throw apiError(500);
    };
    const { root } = await openPage({
      api: { getGroup: async () => ({ data: GROUP_VIEW }), listEvents },
    });
    expect(titleOf(root)).toBe("Triton Eats");
    expect(root.querySelector(".error").textContent).toBe(
      GROUP_PAGE_TEXT.eventsFailed,
    );
  });

  it("shows the loading states while the group and its events load", async () => {
    let finishEvents;
    const listEvents = () =>
      new Promise((resolveEvents) => {
        finishEvents = resolveEvents;
      });
    const root = document.createElement("section");
    const page = createGroupPageView(
      root,
      pageDependencies({
        api: { getGroup: async () => ({ data: GROUP_VIEW }), listEvents },
      }),
    );
    const opening = page.open(GROUP_URI);
    expect(titleOf(root)).toBe(GROUP_PAGE_TEXT.loading);
    await flush();
    expect(root.querySelector(".loading").textContent).toBe(
      GROUP_PAGE_TEXT.loadingEvents,
    );
    finishEvents({ data: { events: [] } });
    await opening;
    expect(root.querySelector(".empty")).not.toBeNull();
  });

  it("drops a load that finishes after the page was closed", async () => {
    let finishGroup;
    const getGroup = () =>
      new Promise((resolveGroup) => {
        finishGroup = resolveGroup;
      });
    const root = document.createElement("section");
    const page = createGroupPageView(
      root,
      pageDependencies({ api: { getGroup, listEvents: vi.fn() } }),
    );
    const opening = page.open(GROUP_URI);
    page.close();
    finishGroup({ data: GROUP_VIEW });
    await opening;
    expect(root.children).toHaveLength(0);
    expect(page.isOpen).toBe(false);
    expect(page.currentUri).toBeNull();
  });

  it("redraws on refresh only while open (e.g. after subscribing)", async () => {
    const subscribed = new Set();
    const { root, page } = await openPage({ getSubscribed: () => subscribed });
    subscribed.add(sampleEvent().uri);
    page.refresh();
    expect(
      root.querySelector(
        "[aria-pressed=true], .subscribe--on, [data-subscribed]",
      ),
    ).not.toBeNull();
    page.close();
    page.refresh();
    expect(root.children).toHaveLength(0);
  });

  it("shows a just-created group until the AppView has indexed it", async () => {
    const getGroup = vi
      .fn()
      .mockRejectedValueOnce(apiError(404))
      .mockResolvedValue({ data: { ...GROUP_VIEW, name: "Indexed name" } });
    const root = document.createElement("section");
    const createdGroups = new Map([
      [GROUP_URI, { ...GROUP_VIEW, name: "Just created" }],
    ]);
    const page = createGroupPageView(
      root,
      pageDependencies({
        api: {
          getGroup,
          listEvents: vi.fn(async () => ({ data: { events: [] } })),
        },
        createdGroups,
      }),
    );
    await page.open(GROUP_URI);
    expect(titleOf(root)).toBe("Just created");
    await page.open(GROUP_URI);
    expect(titleOf(root)).toBe("Indexed name");
  });
});

describe("group page helpers", () => {
  it("names the creator by handle, else by DID", () => {
    expect(createdByText(GROUP_VIEW)).toBe("Created by @alice.test");
    expect(createdByText({ ...GROUP_VIEW, authorHandle: null })).toBe(
      "Created by did:plc:abc",
    );
  });

  it("loadGroup treats a malformed route, a non-group answer and 4xx as missing", async () => {
    expect(await loadGroup({}, null)).toEqual({
      status: GROUP_STATUS.missing,
      group: null,
    });
    const notAGroup = { getGroup: async () => ({ data: ["x"] }) };
    expect((await loadGroup(notAGroup, GROUP_URI)).status).toBe(
      GROUP_STATUS.missing,
    );
    for (const status of [400, 422]) {
      const refusing = {
        getGroup: async () => {
          throw apiError(status);
        },
      };
      expect((await loadGroup(refusing, GROUP_URI)).status).toBe(
        GROUP_STATUS.missing,
      );
    }
  });

  it("loadGroupEvents keeps only event objects, and copes with an odd answer", async () => {
    const api = {
      listEvents: async () => ({ data: { events: [sampleEvent(), null, 3] } }),
    };
    expect((await loadGroupEvents(api, GROUP_URI)).events).toHaveLength(1);
    const odd = { listEvents: async () => ({ data: null }) };
    expect(await loadGroupEvents(odd, GROUP_URI)).toEqual({
      events: [],
      eventsFailed: false,
    });
  });

  it("withCreatedGroup prefers the indexed group and keeps a failure a failure", () => {
    const createdGroups = new Map([[GROUP_URI, GROUP_VIEW]]);
    const loaded = { status: GROUP_STATUS.loaded, group: GROUP_VIEW };
    expect(withCreatedGroup(loaded, createdGroups, GROUP_URI)).toBe(loaded);
    expect(createdGroups.has(GROUP_URI)).toBe(false);
    const failed = { status: GROUP_STATUS.failed, group: null };
    createdGroups.set(GROUP_URI, GROUP_VIEW);
    expect(withCreatedGroup(failed, createdGroups, GROUP_URI)).toBe(failed);
    const missing = { status: GROUP_STATUS.missing, group: null };
    expect(withCreatedGroup(missing, new Map(), GROUP_URI)).toBe(missing);
  });
});
