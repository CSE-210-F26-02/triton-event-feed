import { describe, expect, it, vi } from "vitest";
import {
  CARD_ID_PREFIX,
  hashId,
  renderCard,
  renderCardActions,
  renderCardBadges,
  renderCardGroup,
  renderCardLocation,
  renderCardTags,
  renderCardTime,
  renderCardTitle,
} from "../src/views/list/eventCard.js";
import { SUBSCRIBED_LABEL } from "../src/views/subscribeButton.js";
import { sampleEvent } from "./helpers.js";

/** A time before sampleEvent() starts, so it is upcoming. */
const BEFORE_EVENT = new Date("2026-11-01T00:00:00Z");

describe("hashId", () => {
  it("is stable, short and base 36, and 0 for a missing or non-string value", () => {
    const { uri } = sampleEvent();
    expect(hashId(uri)).toBe(hashId(uri));
    expect(hashId(uri)).toMatch(/^[0-9a-z]+$/);
    expect(hashId(uri)).not.toBe(hashId(`${uri}x`));
    expect(hashId("")).toBe("0");
    expect(hashId(undefined)).toBe("0");
    expect(hashId(42)).toBe("0");
  });
});

describe("renderCardBadges", () => {
  it("adds the Updated badge only for an edited event", () => {
    const edited = sampleEvent({ updatedAt: "2026-11-10T05:00:00Z" });
    const unedited = sampleEvent({ updatedAt: undefined });
    expect(
      renderCardBadges(edited, false).querySelector(".badge--updated"),
    ).not.toBeNull();
    expect(
      renderCardBadges(unedited, false).querySelector(".badge--updated"),
    ).toBeNull();
  });
});

describe("renderCardTitle", () => {
  it("is a heading whose button opens the event", () => {
    const event = sampleEvent();
    const onOpen = vi.fn();
    const heading = renderCardTitle(event, "event-1", onOpen);
    expect(heading.tagName).toBe("H3");
    expect(heading.id).toBe("event-1");
    heading.querySelector("button").click();
    expect(onOpen).toHaveBeenCalledWith(event.uri);
    expect(() =>
      renderCardTitle(event, "event-2", undefined)
        .querySelector("button")
        .click(),
    ).not.toThrow();
  });
});

describe("renderCardTime", () => {
  it("puts the start time in a time element", () => {
    const event = sampleEvent();
    const timeLine = renderCardTime(event, { timeZone: "America/Los_Angeles" });
    expect(timeLine.className).toBe("card__time");
    expect(timeLine.querySelector("time").getAttribute("datetime")).toBe(
      event.startsAt,
    );
  });
});

describe("renderCardLocation", () => {
  it("links the place to the map and shows the distance after Near me", () => {
    const location = renderCardLocation(sampleEvent({ distanceKm: 0.25 }));
    expect(location.className).toBe("card__location");
    expect(location.querySelector("a").textContent).toBe("Price Center");
    expect(location.querySelector(".card__distance").textContent).toBe(
      " · 250 m away",
    );
  });

  it("names an unnamed mappable place 'Map' and shows no distance by default", () => {
    const location = renderCardLocation(
      sampleEvent({ location: { lat: "32.88", lng: "-117.23" } }),
    );
    expect(location.querySelector("a").textContent).toBe("Map");
    expect(location.querySelector(".card__distance")).toBeNull();
  });

  it("shows a place that cannot be mapped as plain text", () => {
    const location = renderCardLocation(
      sampleEvent({ location: { name: "Somewhere" } }),
    );
    expect(location.querySelector("a")).toBeNull();
    expect(location.textContent).toBe("Somewhere");
  });
});

describe("renderCardGroup", () => {
  it("keeps a strongRef group's URI on the line and is null without a group", () => {
    const event = sampleEvent();
    expect(renderCardGroup(event).dataset.groupUri).toBe(event.group.uri);
    expect(renderCardGroup(sampleEvent({ group: undefined }))).toBeNull();
    expect(renderCardGroup(undefined)).toBeNull();
  });

  it("shows the group's name, else its record key, as plain text without a handler", () => {
    const named = renderCardGroup(sampleEvent({ groupName: "Triton Eats" }));
    expect(named.textContent).toBe("Triton Eats");
    expect(named.querySelector("button")).toBeNull();
    expect(renderCardGroup(sampleEvent()).textContent).toBe("triton-eats");
  });

  it("opens the group's page from a link-like button", () => {
    const onOpenGroup = vi.fn();
    const event = sampleEvent({ groupName: "Triton Eats" });
    const button = renderCardGroup(event, { onOpenGroup }).querySelector(
      "button.group-link",
    );
    expect(button.textContent).toBe("Triton Eats");
    expect(button.dataset.focusKey).toBe(`group:${event.uri}`);
    button.click();
    expect(onOpenGroup).toHaveBeenCalledWith(event.group.uri);
  });
});

describe("renderCardTags", () => {
  it("renders one pressed-state chip per tag that filters by it", () => {
    const onTagClick = vi.fn();
    const chips = renderCardTags(sampleEvent(), {
      activeTags: ["free"],
      onTagClick,
    });
    const buttons = [...chips.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "#food",
      "#free",
    ]);
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    buttons[0].click();
    expect(onTagClick).toHaveBeenCalledWith("food");
  });

  it("is null for no tags, an empty list or a non-list", () => {
    expect(renderCardTags(sampleEvent({ tags: undefined }), {})).toBeNull();
    expect(renderCardTags(sampleEvent({ tags: [] }), {})).toBeNull();
    expect(renderCardTags(sampleEvent({ tags: "food" }), {})).toBeNull();
  });
});

describe("renderCardActions", () => {
  it("shows the Subscribe toggle in its subscribed state", () => {
    const event = sampleEvent();
    const actions = renderCardActions(event, false, {
      subscribed: new Set([event.uri]),
    });
    expect(actions.querySelector("[data-action=subscribe]").textContent).toBe(
      SUBSCRIBED_LABEL,
    );
  });
});

describe("renderCard", () => {
  it("labels the card by its title, with the default id prefix", () => {
    const card = renderCard(sampleEvent(), { now: BEFORE_EVENT });
    const titleId = card.querySelector("h3").id;
    expect(titleId.startsWith(`${CARD_ID_PREFIX}-`)).toBe(true);
    expect(card.getAttribute("aria-labelledby")).toBe(titleId);
  });

  // Bug fix: the old card appended `event.tags?.length && …`, which is the number 0
  // for an empty list, so a stray "0" appeared on the card.
  it("shows no stray 0 for an event with an empty tag list", () => {
    const card = renderCard(sampleEvent({ tags: [] }), { now: BEFORE_EVENT });
    expect(card.querySelector(".chips")).toBeNull();
    const textNodes = [...card.childNodes].filter(
      (node) => node.nodeType === Node.TEXT_NODE,
    );
    expect(textNodes.map((node) => node.textContent)).not.toContain("0");
    expect(card.textContent).not.toMatch(/0$/);
  });
});

describe("renderCard clicks (#13)", () => {
  it("opens the event from anywhere on the card except its own controls", () => {
    const onOpen = vi.fn();
    const event = sampleEvent();
    const card = renderCard(event, { onOpen, now: BEFORE_EVENT });
    document.body.replaceChildren(card);
    card.querySelector(".card__time, p").click();
    expect(onOpen).toHaveBeenCalledWith(event.uri);
    onOpen.mockClear();
    const control = document.createElement("button");
    card.append(control);
    control.click();
    expect(onOpen).not.toHaveBeenCalled();
    document.body.replaceChildren();
  });
});
