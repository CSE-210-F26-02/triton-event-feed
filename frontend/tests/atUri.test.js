import { describe, expect, it } from "vitest";
import { AT_URI_SCHEME, buildAtUri, parseAtUri } from "../src/atUri.js";
import { EVENT_NSID } from "../src/lexicon/eventSchema.js";

const EVENT_URI = `at://did:plc:host/${EVENT_NSID}/3kevent`;

describe("buildAtUri", () => {
  it("joins the three parts after the at:// scheme", () => {
    expect(buildAtUri("did:plc:host", EVENT_NSID, "3kevent")).toBe(EVENT_URI);
    expect(EVENT_URI.startsWith(AT_URI_SCHEME)).toBe(true);
  });
});

describe("parseAtUri", () => {
  it("splits a record address into its parts", () => {
    expect(parseAtUri(EVENT_URI)).toEqual({
      repoDid: "did:plc:host",
      collection: EVENT_NSID,
      recordKey: "3kevent",
    });
  });

  it("round-trips buildAtUri", () => {
    const { repoDid, collection, recordKey } = parseAtUri(EVENT_URI);
    expect(buildAtUri(repoDid, collection, recordKey)).toBe(EVENT_URI);
  });

  it.each([
    null,
    undefined,
    42,
    {},
    "",
    "https://did:plc:host/app.communitymap.event/3k",
    "at://did:plc:host",
    "at://did:plc:host/app.communitymap.event",
    "at://did:plc:host/app.communitymap.event/",
    "at://did:plc:host/app.communitymap.event/3k/extra",
    "at://did:plc:host/app.communitymap.event/3k?query",
    "at://did:plc:host/app.communitymap.event/3k#fragment",
  ])("refuses %j", (value) => {
    expect(parseAtUri(value)).toBeNull();
  });
});
