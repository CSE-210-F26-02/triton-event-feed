import { describe, expect, it, vi } from "vitest";
import fullFixture from "../../fixtures/event/valid/full.json";
import minimalFixture from "../../fixtures/event/valid/minimal.json";
import missingLatFixture from "../../fixtures/event/invalid/missing-lat.json";
import { findLexiconIssues } from "../src/lexicon/eventIssues.js";
import { UNTITLED_EVENT_NAME } from "../src/lexicon/eventView.js";
import {
  INVALID_RECORD_NOTICE,
  PENDING_EVENT_NOTICE,
  TIME_NOT_SPECIFIED,
  applyLexiconIssues,
  renderDetail,
} from "../src/views/detail/detailArticle.js";
import { renderActions } from "../src/views/detail/detailActions.js";
import { renderNotFound } from "../src/views/detail/detailPages.js";
import { createDetailView } from "../src/views/detail/detailView.js";
import {
  PRIVACY_NOTE_ID,
  SUBSCRIBED_LABEL,
  SUBSCRIPTION_PRIVACY_NOTE,
} from "../src/views/subscribeButton.js";
import { lexiconEventView, sampleEvent } from "./helpers.js";

const BEFORE_EVENT = new Date("2026-11-11T12:00:00Z");
const AFTER_EVENT = new Date("2026-11-12T00:00:00Z");
const UTC_OPTIONS = { locale: "en-US", timeZone: "UTC", now: BEFORE_EVENT };

/** Pin map stand-in so tests never load Leaflet. */
const fakePinMap = () => ({ show: vi.fn(async () => {}), destroy: vi.fn() });

describe("detailView.renderDetail", () => {
  it("shows title, local time, location, tags, group and linked host", () => {
    const article = renderDetail(sampleEvent(), UTC_OPTIONS);
    expect(article.querySelector("#detail-title").textContent).toBe(
      "Taco Tuesday",
    );
    expect(article.querySelector(".detail__when").textContent).toBe(
      "Wednesday, November 11, 2026 · 7:00 PM – 9:00 PM UTC",
    );
    expect(article.textContent).toContain("Price Center");
    expect(article.querySelector(".detail__address").textContent).toBe(
      "9500 Gilman Dr",
    );
    expect(
      [...article.querySelectorAll(".detail__tags li")].map(
        (listItem) => listItem.textContent,
      ),
    ).toEqual(["#food", "#free"]);
    expect(article.querySelector(".detail__group").textContent).toBe(
      "triton-eats", // the group record's key: the event has no groupName
    );
    const host = article.querySelector(".detail__host");
    expect(host.textContent).toBe("@alice.test");
    expect(host.getAttribute("href")).toBe(
      "https://bsky.app/profile/alice.test",
    );
    expect(article.querySelector(".detail__map")).not.toBeNull();
  });

  it("escapes the description and lists updates newest first", () => {
    const article = renderDetail(
      sampleEvent({
        description: "<b>Bring</b> a plate",
        updates: [
          { text: "Moved inside", createdAt: "2026-11-11T18:00:00Z" },
          { text: "Starting soon!", createdAt: "2026-11-11T18:30:00Z" },
        ],
      }),
      UTC_OPTIONS,
    );
    expect(article.querySelector(".detail__description").textContent).toBe(
      "<b>Bring</b> a plate",
    );
    expect(article.querySelector("b")).toBeNull();
    expect(
      [...article.querySelectorAll(".updates p")].map(
        (paragraph) => paragraph.textContent,
      ),
    ).toEqual(["Starting soon!", "Moved inside"]);
  });

  it('shows "Updated <time>" only when the event was edited', () => {
    expect(
      renderDetail(sampleEvent(), UTC_OPTIONS).querySelector(
        ".detail__updated",
      ),
    ).toBeNull();
    const edited = renderDetail(
      sampleEvent({ updatedAt: "2026-11-10T15:30:00Z" }),
      UTC_OPTIONS,
    );
    expect(edited.querySelector(".detail__updated").textContent).toBe(
      "Updated Nov 10, 3:30 PM",
    );
  });

  it('shows "This event has ended" for past events and hides Subscribe', () => {
    const upcoming = renderDetail(sampleEvent(), {
      ...UTC_OPTIONS,
      onToggleSubscribe: () => {},
    });
    expect(upcoming.textContent).not.toContain("This event has ended");
    expect(upcoming.querySelector("[data-action=subscribe]")).not.toBeNull();

    const ended = renderDetail(sampleEvent({ status: "live" }), {
      ...UTC_OPTIONS,
      now: AFTER_EVENT,
      onToggleSubscribe: () => {},
    });
    expect(ended.querySelector(".detail__ended").textContent).toBe(
      "This event has ended",
    );
    expect(ended.querySelector(".badge--live")).toBeNull();
    expect(ended.querySelector(".badge--ended").textContent).toBe("Ended");
    expect(ended.querySelector("[data-action=subscribe]")).toBeNull();
  });

  it("shows both badges for an event that is ending soon", () => {
    const article = renderDetail(sampleEvent({ status: "ending_soon" }), {
      ...UTC_OPTIONS,
      now: new Date("2026-11-11T20:30:00Z"),
    });
    expect(
      [...article.querySelectorAll(".detail__header .badge")].map(
        (badge) => badge.textContent,
      ),
    ).toEqual(["Happening now", "Ending soon"]);
  });

  it("only links http(s) source URLs", () => {
    const article = renderDetail(
      sampleEvent({ sourceUrl: "javascript:alert(1)" }),
      UTC_OPTIONS,
    );
    expect(article.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it("wires Back and Copy link", () => {
    const onClose = vi.fn();
    const onCopyLink = vi.fn();
    const article = renderDetail(sampleEvent(), {
      ...UTC_OPTIONS,
      onClose,
      onCopyLink,
    });
    const buttons = [...article.querySelectorAll(".detail__toolbar button")];
    buttons.find((button) => button.textContent.includes("Back")).click();
    buttons.find((button) => button.textContent === "Copy link").click();
    expect(onClose).toHaveBeenCalled();
    expect(onCopyLink).toHaveBeenCalledWith(sampleEvent().uri);
  });
});

describe("detailView.renderActions", () => {
  const labels = (buttons) => buttons.map((button) => button.textContent);

  /**
   * The action rendered in a named slot.
   * @param {HTMLElement[]} actions - from renderActions
   * @param {string} slot - "directions" or "calendar"
   * @returns {HTMLElement|undefined} - the menu holding that slot's button
   */
  const menuInSlot = (actions, slot) =>
    actions.find((action) => action.querySelector(`[data-slot="${slot}"]`));

  /**
   * The items of an action menu, by visible label.
   * @param {HTMLElement} menu - a menu from renderActions
   * @returns {Record<string, HTMLElement>} - label -> item
   */
  const menuItems = (menu) =>
    Object.fromEntries(
      [...menu.querySelectorAll(".menu__item")].map((item) => [
        item.textContent,
        item,
      ]),
    );

  it("offers Get directions in Google Maps, Apple Maps and OpenStreetMap (#21)", () => {
    const onCopyCoordinates = vi.fn();
    const menu = menuInSlot(
      renderActions(sampleEvent(), { onCopyCoordinates }),
      "directions",
    );
    const trigger = menu.querySelector("[data-slot=directions]");
    expect(trigger.textContent).toBe("Get directions");
    expect(trigger.disabled).toBe(false);
    const items = menuItems(menu);
    expect(Object.keys(items)).toEqual([
      "Google Maps",
      "Apple Maps",
      "OpenStreetMap",
      "Copy coordinates",
    ]);
    expect(items["Google Maps"].href).toContain("32.8797%2C-117.2362");
    expect(items["Google Maps"].target).toBe("_blank");
    expect(items["Google Maps"].rel).toBe("noopener noreferrer");
    items["Copy coordinates"].click();
    expect(onCopyCoordinates).toHaveBeenCalledWith("32.8797, -117.2362");
  });

  it("leaves out Copy coordinates without a handler, and directions without a place", () => {
    const withoutHandler = menuInSlot(
      renderActions(sampleEvent()),
      "directions",
    );
    expect(Object.keys(menuItems(withoutHandler))).not.toContain(
      "Copy coordinates",
    );
    const nowhere = sampleEvent({ location: {} });
    expect(menuInSlot(renderActions(nowhere), "directions")).toBeUndefined();
  });

  it("offers Add to calendar as an .ics download or a Google Calendar link (#22)", () => {
    const onDownloadIcs = vi.fn();
    const pageUrlFor = vi.fn(() => "https://feed.example/#/event/x/y");
    const menu = menuInSlot(
      renderActions(sampleEvent(), { onDownloadIcs, pageUrlFor }),
      "calendar",
    );
    const items = menuItems(menu);
    expect(Object.keys(items)).toEqual(["Download .ics", "Google Calendar"]);
    expect(items["Google Calendar"].href).toContain(
      "dates=20261111T190000Z%2F20261111T210000Z",
    );
    items["Download .ics"].click();
    expect(pageUrlFor).toHaveBeenCalledWith(sampleEvent().uri);
    const [exportedEvent, pageUrl] = onDownloadIcs.mock.calls[0];
    expect(exportedEvent.name).toBe(sampleEvent().name);
    expect(pageUrl).toBe("https://feed.example/#/event/x/y");
  });

  it("hides Add to calendar for ended events (#10) and events without times", () => {
    expect(
      menuInSlot(renderActions(sampleEvent(), { ended: true }), "calendar"),
    ).toBeUndefined();
    const untimed = sampleEvent({ startsAt: "not a date" });
    expect(menuInSlot(renderActions(untimed), "calendar")).toBeUndefined();
    const article = renderDetail(sampleEvent(), {
      ...UTC_OPTIONS,
      now: AFTER_EVENT,
    });
    expect(article.querySelector("[data-slot=calendar]")).toBeNull();
    expect(article.querySelector("[data-slot=directions]")).not.toBeNull();
  });

  it("renders a disabled Subscribe placeholder without a handler", () => {
    const [subscribe] = renderActions(sampleEvent());
    expect(subscribe.textContent).toBe("Subscribe");
    expect(subscribe.disabled).toBe(true);
  });

  it("toggles subscription and reflects state with aria-pressed", () => {
    const onToggleSubscribe = vi.fn();
    const [subscribe] = renderActions(sampleEvent(), {
      onToggleSubscribe,
      subscribed: true,
    });
    expect(subscribe.textContent).toBe(SUBSCRIBED_LABEL);
    expect(subscribe.getAttribute("aria-pressed")).toBe("true");
    subscribe.click();
    // The whole EventView is handed over, so the subscription record gets its cid.
    expect(onToggleSubscribe).toHaveBeenCalledWith(sampleEvent());
  });

  it("shows Edit / Delete only to the host", () => {
    const visitorActions = labels(renderActions(sampleEvent()));
    expect(visitorActions).not.toContain("Edit");
    expect(visitorActions).not.toContain("Delete");
    const onEdit = vi.fn();
    const buttons = renderActions(sampleEvent(), { canEdit: true, onEdit });
    buttons.find((button) => button.dataset.action === "edit").click();
    expect(onEdit).toHaveBeenCalledWith(sampleEvent());
  });

  it("marks Edit and Delete as needing a connection (#30)", () => {
    const root = document.createElement("div");
    root.append(...renderActions(sampleEvent(), { canEdit: true }));
    for (const action of ["edit", "delete"])
      expect(
        root.querySelector(`[data-action=${action}]`).dataset
          .requiresConnection,
      ).toBe("true");
  });

  it("asks in the page before deleting, and Cancel deletes nothing", () => {
    const onDelete = vi.fn();
    const root = document.createElement("div");
    root.append(...renderActions(sampleEvent(), { canEdit: true, onDelete }));
    const deleteButton = root.querySelector("[data-action=delete]");
    const panel = root.querySelector(".delete-confirm");
    expect(panel.hidden).toBe(true);

    deleteButton.click();
    expect(onDelete).not.toHaveBeenCalled();
    expect(panel.hidden).toBe(false);
    expect(panel.getAttribute("role")).toBe("alertdialog");
    expect(panel.textContent).toContain(`Delete “${sampleEvent().name}”?`);
    root.querySelector("[data-action=cancel-delete]").click();
    expect(panel.hidden).toBe(true);
    expect(onDelete).not.toHaveBeenCalled();

    deleteButton.click();
    root.querySelector("[data-action=confirm-delete]").click();
    expect(onDelete).toHaveBeenCalledWith(sampleEvent());
  });
});

describe("detailView subscribe slot (#19)", () => {
  it("links the Subscribe button to visible privacy help text", () => {
    const article = renderDetail(sampleEvent(), {
      ...UTC_OPTIONS,
      onToggleSubscribe: () => {},
    });
    const button = article.querySelector("[data-action=subscribe]");
    const note = article.querySelector(`#${PRIVACY_NOTE_ID}`);
    expect(note.textContent).toBe(SUBSCRIPTION_PRIVACY_NOTE);
    expect(button.getAttribute("aria-describedby")).toBe(PRIVACY_NOTE_ID);
    expect(button.title).toBe(SUBSCRIPTION_PRIVACY_NOTE);
  });

  it("shows no Subscribe button and no privacy note on an ended event", () => {
    const article = renderDetail(sampleEvent(), {
      ...UTC_OPTIONS,
      now: AFTER_EVENT,
      onToggleSubscribe: () => {},
    });
    expect(article.querySelector("[data-action=subscribe]")).toBeNull();
    expect(article.querySelector(`#${PRIVACY_NOTE_ID}`)).toBeNull();
  });

  it("keeps Subscribed ✓ on an ended event the user follows, to allow unsubscribing", () => {
    const onToggleSubscribe = vi.fn();
    const [button] = renderActions(sampleEvent(), {
      ended: true,
      subscribed: true,
      onToggleSubscribe,
    });
    expect(button.textContent).toBe(SUBSCRIBED_LABEL);
    button.click();
    expect(onToggleSubscribe).toHaveBeenCalledWith(sampleEvent());
  });

  it("shows no privacy note when subscriptions are unavailable", () => {
    const article = renderDetail(sampleEvent(), UTC_OPTIONS);
    expect(article.querySelector(`#${PRIVACY_NOTE_ID}`)).toBeNull();
  });
});

describe("detailView.renderNotFound", () => {
  it("is friendly and offers a way back", () => {
    const onClose = vi.fn();
    const page = renderNotFound({ onClose });
    expect(page.querySelector("#detail-title").textContent).toBe(
      "Event not found",
    );
    page.querySelector(".button--primary").click();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("detailView.createDetailView", () => {
  /** Build a controller with a fake pin map and the given api/deps. */
  function setup(dependencies) {
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const pinMaps = [];
    const view = createDetailView(root, {
      now: () => BEFORE_EVENT,
      pinMapFactory: () => {
        const pinMap = fakePinMap();
        pinMaps.push(pinMap);
        return pinMap;
      },
      ...dependencies,
    });
    return { root, view, pinMaps };
  }

  it("loads via api.getEvent, renders it and shows the pin", async () => {
    const api = {
      getEvent: vi.fn(async () => ({ data: sampleEvent(), stale: false })),
    };
    const { root, view, pinMaps } = setup({ api });
    await view.open(sampleEvent().uri);
    expect(api.getEvent).toHaveBeenCalledWith(sampleEvent().uri);
    expect(root.querySelector("#detail-title").textContent).toBe(
      "Taco Tuesday",
    );
    expect(document.activeElement).toBe(root.querySelector("#detail-title"));
    // The pin map gets the sanitized display event (same name / location strings).
    expect(pinMaps.at(-1).show).toHaveBeenCalledWith(
      expect.objectContaining({
        uri: sampleEvent().uri,
        name: "Taco Tuesday",
        location: expect.objectContaining({ lat: "32.8797", lng: "-117.2362" }),
      }),
    );
    expect(view.currentUri).toBe(sampleEvent().uri);
    expect(view.currentEvent).toEqual(sampleEvent());
  });

  it('shows "Event not found" on 404 and for malformed links', async () => {
    const api = {
      getEvent: vi.fn(async () => {
        throw Object.assign(new Error("nf"), { status: 404 });
      }),
    };
    const { root, view } = setup({ api });
    await view.open("at://did:plc:nope/app.communitymap.event/zzz");
    expect(root.textContent).toContain("Event not found");
    await view.open(null);
    expect(root.textContent).toContain("Event not found");
    expect(api.getEvent).toHaveBeenCalledTimes(1);
  });

  it("renders the feed copy at once and keeps it (as saved) when the fetch fails", async () => {
    let failFetch;
    const api = {
      getEvent: () =>
        new Promise((_resolve, reject) => {
          failFetch = reject;
        }),
    };
    const { root, view } = setup({ api, findEvent: () => sampleEvent() });
    const pending = view.open(sampleEvent().uri);
    expect(root.querySelector("#detail-title").textContent).toBe(
      "Taco Tuesday",
    );
    failFetch(new Error("offline"));
    await pending;
    expect(root.textContent).toContain("Taco Tuesday");
    expect(root.textContent).toContain("Saved copy");
  });

  it("keeps showing a just-posted (pending) event when the AppView 404s (#8)", async () => {
    const api = {
      getEvent: vi.fn(async () => {
        throw Object.assign(new Error("not indexed yet"), { status: 404 });
      }),
    };
    const justPosted = sampleEvent({ name: "Fresh event", pending: true });
    const { root, view } = setup({ api, findEvent: () => justPosted });
    const opening = view.open(justPosted.uri);
    expect(root.querySelector("#detail-title").textContent).toBe("Fresh event");
    await opening;
    expect(root.textContent).toContain("Fresh event");
    expect(root.textContent).toContain(PENDING_EVENT_NOTICE);
    expect(root.textContent).not.toContain("Event not found");
    expect(root.textContent).not.toContain("Saved copy");
  });

  it("replaces a pending copy with the indexed one once the AppView has it (#8)", async () => {
    const indexed = sampleEvent({ name: "Indexed name" });
    const api = { getEvent: vi.fn(async () => ({ data: indexed })) };
    const { root, view } = setup({
      api,
      findEvent: () => sampleEvent({ name: "Local name", pending: true }),
    });
    await view.open(indexed.uri);
    expect(root.textContent).toContain("Indexed name");
    expect(root.textContent).not.toContain(PENDING_EVENT_NOTICE);
  });

  it('still shows "Event not found" for a 404 on an event that is not pending', async () => {
    const api = {
      getEvent: vi.fn(async () => {
        throw Object.assign(new Error("gone"), { status: 404 });
      }),
    };
    const { root, view } = setup({ api, findEvent: () => sampleEvent() });
    await view.open(sampleEvent().uri);
    expect(root.textContent).toContain("Event not found");
  });

  it("offers a retry when an uncached event fails to load", async () => {
    const api = {
      getEvent: vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce({ data: sampleEvent(), stale: false }),
    };
    const { root, view } = setup({ api });
    await view.open(sampleEvent().uri);
    expect(root.textContent).toContain("Could not load this event");
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Try again")
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("#detail-title").textContent).toBe(
        "Taco Tuesday",
      ),
    );
  });

  it("ignores a slow response for an event the user already left", async () => {
    const resolvers = {};
    const api = {
      getEvent: (uri) =>
        new Promise((resolve) => {
          resolvers[uri] = resolve;
        }),
    };
    const { root, view } = setup({ api });
    const firstOpen = view.open("at://did:plc:a/app.communitymap.event/1");
    const secondOpen = view.open("at://did:plc:a/app.communitymap.event/2");
    resolvers["at://did:plc:a/app.communitymap.event/2"]({
      data: sampleEvent({ name: "Second" }),
      stale: false,
    });
    await secondOpen;
    resolvers["at://did:plc:a/app.communitymap.event/1"]({
      data: sampleEvent({ name: "First" }),
      stale: false,
    });
    await firstOpen;
    expect(root.querySelector("#detail-title").textContent).toBe("Second");
  });

  it("refreshActions updates subscription state without re-rendering the pane", async () => {
    let subscribed = false;
    const api = {
      getEvent: async () => ({ data: sampleEvent(), stale: false }),
    };
    const { root, view, pinMaps } = setup({
      api,
      isSubscribed: () => subscribed,
      onToggleSubscribe: () => {},
    });
    await view.open(sampleEvent().uri);
    const title = root.querySelector("#detail-title");
    const pinMapCount = pinMaps.length;
    subscribed = true;
    view.refreshActions();
    expect(root.querySelector("[data-action=subscribe]").textContent).toBe(
      SUBSCRIBED_LABEL,
    );
    expect(root.querySelector("#detail-title")).toBe(title);
    expect(pinMaps).toHaveLength(pinMapCount);
  });

  it("refreshActions keeps an open Get directions menu open", async () => {
    const api = {
      getEvent: async () => ({ data: sampleEvent(), stale: false }),
    };
    const { root, view } = setup({ api });
    await view.open(sampleEvent().uri);
    root.querySelector("button[data-slot=directions]").click();
    view.refreshActions();
    const trigger = root.querySelector("button[data-slot=directions]");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(
      root.querySelector(`#${trigger.getAttribute("aria-controls")}`).hidden,
    ).toBe(false);
  });

  it("close clears the pane and releases the pin map", async () => {
    const api = {
      getEvent: async () => ({ data: sampleEvent(), stale: false }),
    };
    const { root, view, pinMaps } = setup({ api });
    await view.open(sampleEvent().uri);
    view.close();
    expect(root.children).toHaveLength(0);
    expect(pinMaps.at(-1).destroy).toHaveBeenCalled();
    expect(view.currentUri).toBeNull();
  });
});

describe("detailView.renderDetail with lexicon records", () => {
  /** A valid event built from the shared full fixture (fixtures/event/valid/full.json). */
  const lexiconEvent = (over) => lexiconEventView(fullFixture.record, over);
  const BEFORE_HACKATHON = new Date("2026-12-01T00:00:00Z");
  const LOS_ANGELES_TIME = {
    locale: "en-US",
    timeZone: "America/Los_Angeles",
    now: BEFORE_HACKATHON,
  };

  it("renders every lexicon field in local time with no warning", () => {
    const event = lexiconEvent();
    const article = renderDetail(event, {
      ...LOS_ANGELES_TIME,
      lexiconIssues: findLexiconIssues(event),
    });
    expect(article.querySelector("#detail-title").textContent).toBe(
      "Triton Hackathon Kickoff",
    );
    expect(article.querySelector(".detail__when").textContent).toBe(
      "Friday, December 4, 2026 · 5:00 PM – 8:00 PM PST",
    );
    expect(
      article.querySelector(".detail__when").getAttribute("datetime"),
    ).toBe("2026-12-04T17:00:00.000-08:00");
    expect(article.textContent).toContain("Price Center Ballroom East");
    expect(article.querySelector(".detail__address").textContent).toBe(
      "9500 Gilman Dr, La Jolla, CA 92093",
    );
    expect(
      [...article.querySelectorAll(".detail__tags li")].map(
        (listItem) => listItem.textContent,
      ),
    ).toEqual(["#hackathon", "#cse", "#free-food"]);
    expect(article.querySelector(".detail__description").textContent).toBe(
      fullFixture.record.description,
    );
    expect(article.querySelector(".detail__host").getAttribute("href")).toBe(
      "https://bsky.app/profile/host.test",
    );
    expect(article.querySelector(".detail__invalid")).toBeNull();
    expect(article.dataset.lexiconValid).toBe("true");
  });

  it("labels a strongRef group with its record key while no group name is known", () => {
    const group = renderDetail(lexiconEvent(), LOS_ANGELES_TIME).querySelector(
      ".detail__group",
    );
    expect(group.textContent).toBe("3lbxq7k2mzs2a");
    expect(group.dataset.groupUri).toBe(fullFixture.record.group.uri);
  });

  it("keeps the group's URI on the element", () => {
    const group = renderDetail(sampleEvent(), UTC_OPTIONS).querySelector(
      ".detail__group",
    );
    expect(group.textContent).toBe("triton-eats");
    expect(group.dataset.groupUri).toBe(
      "at://did:plc:abc/app.communitymap.group/triton-eats",
    );
  });

  it("shows the group's name as a button that opens the group's page (#17)", () => {
    const onOpenGroup = vi.fn();
    const event = sampleEvent({ groupName: "Triton Eats" });
    const groupLink = renderDetail(event, {
      ...UTC_OPTIONS,
      onOpenGroup,
    }).querySelector(".detail__group button.group-link");
    expect(groupLink.textContent).toBe("Triton Eats");
    groupLink.click();
    expect(onOpenGroup).toHaveBeenCalledWith(event.group.uri);
  });

  it("renders the minimal fixture: no group, tags, description or address", () => {
    const article = renderDetail(lexiconEventView(minimalFixture.record), {
      ...UTC_OPTIONS,
      now: new Date("2026-11-30T00:00:00Z"),
    });
    expect(article.querySelector(".detail__group")).toBeNull();
    expect(article.querySelector(".detail__tags")).toBeNull();
    expect(article.querySelector(".detail__description")).toBeNull();
    expect(article.querySelector(".detail__address")).toBeNull();
    expect(article.textContent).toContain("Location not specified");
    expect(article.querySelector(".detail__invalid")).toBeNull();
  });

  it("shows the ended notice for a lexicon event whose endsAt has passed", () => {
    const article = renderDetail(lexiconEvent(), {
      ...LOS_ANGELES_TIME,
      now: new Date("2026-12-05T12:00:00Z"),
    });
    expect(article.querySelector(".detail__ended").textContent).toBe(
      "This event has ended",
    );
  });

  it("hands the original EventView (not the display copy) to Edit", () => {
    const onEdit = vi.fn();
    const event = lexiconEvent();
    renderDetail(event, { ...LOS_ANGELES_TIME, canEdit: true, onEdit })
      .querySelector("[data-action=edit]")
      .click();
    expect(onEdit).toHaveBeenCalledWith(event);
  });
});

describe("detailView.renderDetail best-effort for records that break the lexicon", () => {
  it("renders the record with a warning when it fails validation", () => {
    const event = lexiconEventView(missingLatFixture.record);
    const article = renderDetail(event, {
      ...UTC_OPTIONS,
      lexiconIssues: findLexiconIssues(event),
    });
    expect(article.querySelector(".detail__invalid").textContent).toBe(
      INVALID_RECORD_NOTICE,
    );
    expect(article.dataset.lexiconValid).toBe("false");
    expect(article.querySelector("#detail-title").textContent).toBe(
      missingLatFixture.record.name,
    );
  });

  it("falls back to placeholders instead of crashing on unusable fields", () => {
    const event = {
      uri: sampleEvent().uri,
      name: 42,
      startsAt: "soon",
      location: "somewhere",
      tags: "food",
      group: { uri: "nope" },
      updates: [{ text: "ok", createdAt: "bad" }],
    };
    const article = renderDetail(event, {
      ...UTC_OPTIONS,
      lexiconIssues: findLexiconIssues(event),
    });
    expect(article.querySelector("#detail-title").textContent).toBe(
      UNTITLED_EVENT_NAME,
    );
    expect(article.querySelector(".detail__when").textContent).toBe(
      TIME_NOT_SPECIFIED,
    );
    expect(article.textContent).toContain("Location not specified");
    expect(article.querySelector(".detail__tags")).toBeNull();
    expect(article.querySelector(".detail__group")).toBeNull();
    expect(article.textContent).toContain("No announcements yet.");
    expect(article.querySelector(".detail__invalid")).not.toBeNull();
  });

  it('leaves data-uri off (instead of writing "null") when the record has no URI', () => {
    const article = renderDetail({ name: "No URI" }, UTC_OPTIONS);
    expect(article.hasAttribute("data-uri")).toBe(false);
    expect(article.querySelector(".detail__toolbar").textContent).not.toContain(
      "Copy link",
    );
  });

  it("shows just the start time when the end time is unusable", () => {
    const article = renderDetail(
      sampleEvent({ endsAt: "whenever" }),
      UTC_OPTIONS,
    );
    expect(article.querySelector(".detail__when").textContent).toBe(
      "Nov 11, 7:00 PM",
    );
  });

  it("never renders record text as HTML", () => {
    const article = renderDetail(
      sampleEvent({
        name: "<img src=x onerror=alert(1)>",
        location: { name: "<script>x()</script>", lat: "1", lng: "1" },
        tags: ["<b>tag</b>"],
      }),
      UTC_OPTIONS,
    );
    expect(article.querySelector("img, script, b")).toBeNull();
    expect(article.querySelector("#detail-title").textContent).toBe(
      "<img src=x onerror=alert(1)>",
    );
  });
});

describe("detailView.createDetailView with lexicon records", () => {
  /** Build a controller with a fake pin map and the given deps. */
  function setup(dependencies) {
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const view = createDetailView(root, {
      now: () => BEFORE_EVENT,
      pinMapFactory: fakePinMap,
      onInvalidRecord: vi.fn(),
      ...dependencies,
    });
    return { root, view };
  }

  it("does not fetch, and shows Event not found, for URIs that are not events", async () => {
    const api = { getEvent: vi.fn() };
    const { root, view } = setup({ api });
    for (const uri of [
      "at://did:plc:abc/app.bsky.feed.post/3kabc",
      "https://example.com",
      42,
      undefined,
    ]) {
      await view.open(uri);
      expect(root.querySelector("#detail-title").textContent).toBe(
        "Event not found",
      );
    }
    expect(api.getEvent).not.toHaveBeenCalled();
    expect(view.currentUri).toBeNull();
  });

  it("treats a 400 (malformed URI) like a 404", async () => {
    const api = {
      getEvent: vi.fn(async () => {
        throw Object.assign(new Error("bad"), { status: 400 });
      }),
    };
    const { root, view } = setup({ api });
    await view.open(sampleEvent().uri);
    expect(root.querySelector("#detail-title").textContent).toBe(
      "Event not found",
    );
  });

  it("still shows the error page (with retry) for server errors", async () => {
    const api = {
      getEvent: vi.fn(async () => {
        throw Object.assign(new Error("boom"), { status: 503 });
      }),
    };
    const { root, view } = setup({ api });
    await view.open(sampleEvent().uri);
    expect(root.textContent).toContain("Could not load this event");
  });

  it.each([
    ["null", null],
    ["a string", "Taco Tuesday"],
    ["an array", [sampleEvent()]],
  ])(
    "shows Event not found when the API returns %s",
    async (_label, responseData) => {
      const api = {
        getEvent: vi.fn(async () => ({ data: responseData, stale: false })),
      };
      const { root, view } = setup({ api });
      await view.open(sampleEvent().uri);
      expect(root.querySelector("#detail-title").textContent).toBe(
        "Event not found",
      );
    },
  );

  it("shows Event not found when the API resolves with nothing", async () => {
    const api = { getEvent: vi.fn(async () => undefined) };
    const { root, view } = setup({ api });
    await view.open(sampleEvent().uri);
    expect(root.querySelector("#detail-title").textContent).toBe(
      "Event not found",
    );
  });

  it("falls back to the requested URI when the API omits it", async () => {
    const { uri: _uri, ...withoutUri } = lexiconEventView(fullFixture.record);
    const requested = "at://did:plc:host/app.communitymap.event/3lexicon";
    const onCopyLink = vi.fn();
    const api = { getEvent: async () => ({ data: withoutUri, stale: false }) };
    const { root, view } = setup({ api, onCopyLink });
    await view.open(requested);
    expect(view.currentUri).toBe(requested);
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Copy link")
      .click();
    expect(onCopyLink).toHaveBeenCalledWith(requested);
  });

  it("reports lexicon issues and still renders the event best-effort", async () => {
    const broken = lexiconEventView(missingLatFixture.record);
    const onInvalidRecord = vi.fn();
    const api = { getEvent: async () => ({ data: broken, stale: false }) };
    const { root, view } = setup({ api, onInvalidRecord });
    await view.open(broken.uri);
    expect(onInvalidRecord).toHaveBeenCalledWith(
      broken.uri,
      expect.arrayContaining([
        expect.objectContaining({ path: "location.lat" }),
      ]),
    );
    expect(root.querySelector(".detail__invalid")).not.toBeNull();
    expect(root.querySelector("#detail-title").textContent).toBe(broken.name);
  });

  it("does not report valid lexicon records", async () => {
    const valid = lexiconEventView(fullFixture.record);
    const onInvalidRecord = vi.fn();
    const api = { getEvent: async () => ({ data: valid, stale: false }) };
    const { view } = setup({ api, onInvalidRecord });
    await view.open(valid.uri);
    expect(onInvalidRecord).not.toHaveBeenCalled();
  });

  it("logs lexicon issues with console.warn by default", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = lexiconEventView(missingLatFixture.record);
    const root = document.createElement("div");
    const view = createDetailView(root, {
      api: { getEvent: async () => ({ data: broken, stale: false }) },
      pinMapFactory: fakePinMap,
      now: () => BEFORE_EVENT,
    });
    await view.open(broken.uri);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(broken.uri),
      expect.any(Array),
    );
    warn.mockRestore();
  });

  it("refreshActions keeps working for a lexicon event", async () => {
    let subscribed = false;
    const valid = lexiconEventView(fullFixture.record);
    const api = { getEvent: async () => ({ data: valid, stale: false }) };
    const { root, view } = setup({
      api,
      isSubscribed: () => subscribed,
      onToggleSubscribe: () => {},
      now: () => new Date("2026-12-01T00:00:00Z"),
    });
    await view.open(valid.uri);
    subscribed = true;
    view.refreshActions();
    expect(root.querySelector("[data-action=subscribe]").textContent).toBe(
      SUBSCRIBED_LABEL,
    );
  });
});

describe("detailView record check after the event is shown", () => {
  const brokenEvent = () => lexiconEventView(missingLatFixture.record);
  const LAT_ISSUE = [{ path: "location.lat", message: "lat is required" }];

  /**
   * A record check that answers only when the test says so.
   * @returns {{findEventIssues: Function, answer: (issues: object[]) => void}} - the
   *   check to inject, and how to make it answer
   */
  function controlledCheck() {
    let answer;
    const findEventIssues = vi.fn(
      () => new Promise((resolve) => (answer = resolve)),
    );
    return { findEventIssues, answer: (issues) => answer(issues) };
  }

  it("renderDetail leaves the record unmarked until the check has run", () => {
    const article = renderDetail(brokenEvent(), UTC_OPTIONS);
    expect(article.querySelector(".detail__invalid")).toBeNull();
    expect(article.hasAttribute("data-lexicon-valid")).toBe(false);
  });

  it("applyLexiconIssues marks the article and adds the notice once", () => {
    const article = renderDetail(
      { ...sampleEvent(), updatedAt: "2026-11-11T10:00:00Z" },
      UTC_OPTIONS,
    );
    applyLexiconIssues(article, LAT_ISSUE);
    applyLexiconIssues(article, LAT_ISSUE);
    const notices = article.querySelectorAll(".detail__invalid");
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toBe(INVALID_RECORD_NOTICE);
    expect(
      notices[0].nextElementSibling?.classList.contains("detail__updated"),
    ).toBe(article.querySelector(".detail__updated") !== null);
    expect(article.dataset.lexiconValid).toBe("false");
  });

  it("applyLexiconIssues marks a valid record without a notice, and ignores bad input", () => {
    const article = renderDetail(sampleEvent(), UTC_OPTIONS);
    applyLexiconIssues(article, []);
    expect(article.dataset.lexiconValid).toBe("true");
    expect(article.querySelector(".detail__invalid")).toBeNull();
    expect(() => applyLexiconIssues(null, LAT_ISSUE)).not.toThrow();
    applyLexiconIssues(article, "not a list");
    expect(article.dataset.lexiconValid).toBe("true");
  });

  it("shows the event before the check answers, then adds the notice", async () => {
    const { findEventIssues, answer } = controlledCheck();
    const onInvalidRecord = vi.fn();
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const view = createDetailView(root, {
      api: { getEvent: async () => ({ data: brokenEvent(), stale: false }) },
      pinMapFactory: fakePinMap,
      now: () => BEFORE_EVENT,
      onInvalidRecord,
      findEventIssues,
    });
    const opening = view.open(brokenEvent().uri);
    await vi.waitFor(() => expect(findEventIssues).toHaveBeenCalled());
    expect(root.querySelector("#detail-title").textContent).toBe(
      brokenEvent().name,
    );
    expect(root.querySelector(".detail__invalid")).toBeNull();
    answer(LAT_ISSUE);
    await opening;
    expect(root.querySelector(".detail__invalid")).not.toBeNull();
    expect(onInvalidRecord).toHaveBeenCalledWith(brokenEvent().uri, LAT_ISSUE);
  });

  it("does not mark an event that was replaced before its check answered", async () => {
    const { findEventIssues, answer } = controlledCheck();
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const view = createDetailView(root, {
      api: { getEvent: async () => ({ data: brokenEvent(), stale: false }) },
      pinMapFactory: fakePinMap,
      now: () => BEFORE_EVENT,
      onInvalidRecord: vi.fn(),
      findEventIssues,
    });
    const opening = view.open(brokenEvent().uri);
    await vi.waitFor(() => expect(findEventIssues).toHaveBeenCalled());
    view.close();
    answer(LAT_ISSUE);
    await opening;
    expect(root.querySelector(".detail__invalid")).toBeNull();
  });

  it("keeps the event shown, unmarked, when the check cannot load", async () => {
    const onInvalidRecord = vi.fn();
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const view = createDetailView(root, {
      api: { getEvent: async () => ({ data: brokenEvent(), stale: false }) },
      pinMapFactory: fakePinMap,
      now: () => BEFORE_EVENT,
      onInvalidRecord,
      findEventIssues: () => Promise.reject(new Error("offline")),
    });
    await view.open(brokenEvent().uri);
    expect(root.querySelector("#detail-title").textContent).toBe(
      brokenEvent().name,
    );
    expect(root.querySelector(".detail__invalid")).toBeNull();
    expect(
      root.querySelector("article").hasAttribute("data-lexicon-valid"),
    ).toBe(false);
    expect(onInvalidRecord).not.toHaveBeenCalled();
  });
});
