/**
 * src/records/eventRecord.js: building an app.communitymap.event record from what the
 * compose form collected (checking it is in eventRecordValidation.js, covered with the
 * form in composeView.test.js).
 */
import { describe, expect, it } from "vitest";
import { EVENT_NSID } from "../src/lexicon/eventSchema.js";
import { buildEventRecord } from "../src/records/eventRecord.js";

/** A group link, as an edited event already has one. */
const GROUP = Object.freeze({
  uri: "at://did:plc:abc/app.communitymap.group/triton-eats",
  cid: "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy",
});

describe("buildEventRecord", () => {
  it("builds a lexicon-shaped record: strings for lat/lng, omits empties, ISO createdAt", () => {
    const record = buildEventRecord({
      name: " X ",
      startsAt: "s",
      endsAt: "e",
      locationName: "L",
      lat: 32.5,
      lng: "-117",
      tags: "",
      group: null,
    });
    expect(record).toEqual({
      $type: "app.communitymap.event",
      name: "X",
      startsAt: "s",
      endsAt: "e",
      location: { name: "L", lat: "32.5", lng: "-117" },
      createdAt: record.createdAt,
    });
    expect(new Date(record.createdAt).toISOString()).toBe(record.createdAt);
  });

  it("passes an existing group link through, and never builds one from text", () => {
    const base = { name: "X", startsAt: "s", endsAt: "e", lat: "1", lng: "2" };
    expect(buildEventRecord({ ...base, group: GROUP }).group).toEqual(GROUP);
    expect(
      buildEventRecord({ ...base, group: "Triton Eats" }),
    ).not.toHaveProperty("group");
  });

  it("leaves out an optional place name, and keeps missing coordinates missing", () => {
    const record = buildEventRecord({ name: "X", startsAt: "s", endsAt: "e" });
    expect(record.location).toEqual({});
  });

  it("keeps the address, the description and the given createdAt, trimmed", () => {
    const record = buildEventRecord({
      name: "X",
      description: "  Bring a mug  ",
      startsAt: "s",
      endsAt: "e",
      address: " 9500 Gilman Dr ",
      lat: " 32.88 ",
      lng: "-117.24",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    expect(record.description).toBe("Bring a mug");
    expect(record.location).toEqual({
      address: "9500 Gilman Dr",
      lat: "32.88",
      lng: "-117.24",
    });
    expect(record.createdAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("stores tags normalized and deduplicated, from text or a list", () => {
    const base = { name: "X", startsAt: "s", endsAt: "e" };
    expect(
      buildEventRecord({ ...base, tags: "#Food, food, Music" }).tags,
    ).toEqual(["food", "music"]);
    expect(buildEventRecord({ ...base, tags: ["#Study"] }).tags).toEqual([
      "study",
    ]);
    expect(buildEventRecord({ ...base, tags: " , # " })).not.toHaveProperty(
      "tags",
    );
  });

  it("leaves out a blank description and a group without a CID", () => {
    const record = buildEventRecord({
      name: "X",
      description: "   ",
      startsAt: "s",
      endsAt: "e",
      group: { uri: GROUP.uri },
    });
    expect(record).not.toHaveProperty("description");
    expect(record).not.toHaveProperty("group");
  });

  it("always stamps the event record type", () => {
    expect(buildEventRecord({ name: "X" }).$type).toBe(EVENT_NSID);
  });
});
