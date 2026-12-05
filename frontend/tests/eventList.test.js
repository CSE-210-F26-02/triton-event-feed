import { describe, expect, it } from "vitest";
import {
  dedupeEvents,
  removeEvent,
  replaceEvent,
  upsertEvent,
} from "../src/events/eventList.js";

const firstEvent = {
  uri: "at://did:plc:a/app.communitymap.event/1",
  name: "A",
};
const secondEvent = {
  uri: "at://did:plc:a/app.communitymap.event/2",
  name: "B",
};

describe("eventList", () => {
  it("replaceEvent swaps a listed event and ignores unlisted ones", () => {
    const events = [firstEvent, secondEvent];
    const renamed = { ...secondEvent, name: "B2" };
    expect(replaceEvent(events, renamed)).toEqual([firstEvent, renamed]);
    const unlisted = { uri: "at://elsewhere", name: "C" };
    expect(replaceEvent(events, unlisted)).toEqual(events);
    expect(events[1].name).toBe("B"); // the input is not changed
  });

  it("removeEvent drops only the matching event", () => {
    expect(removeEvent([firstEvent, secondEvent], firstEvent.uri)).toEqual([
      secondEvent,
    ]);
    expect(removeEvent([firstEvent], "at://missing")).toEqual([firstEvent]);
  });

  it("dedupeEvents keeps the first copy of each URI in order", () => {
    const laterCopy = { ...firstEvent, name: "A again" };
    expect(dedupeEvents([firstEvent, secondEvent, laterCopy])).toEqual([
      firstEvent,
      secondEvent,
    ]);
    expect(dedupeEvents([])).toEqual([]);
  });

  it("upsertEvent puts new events first and replaces listed ones in place", () => {
    const thirdEvent = { uri: "at://did:plc:a/app.communitymap.event/3" };
    expect(upsertEvent([firstEvent], thirdEvent)).toEqual([
      thirdEvent,
      firstEvent,
    ]);
    const renamed = { ...firstEvent, name: "A2" };
    expect(upsertEvent([firstEvent, secondEvent], renamed)).toEqual([
      renamed,
      secondEvent,
    ]);
  });
});
