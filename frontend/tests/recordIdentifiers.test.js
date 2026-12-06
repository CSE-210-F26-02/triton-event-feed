import { describe, expect, it } from "vitest";
import {
  AT_URI_SCHEME,
  buildAtUri,
  generateTimestampRecordKey,
  parseAtUri,
} from "../src/records/recordIdentifiers.js";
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

describe("generateTimestampRecordKey", () => {
  it("is 13 base32-sortable chars and monotonic", () => {
    const firstKey = generateTimestampRecordKey(1731300000000);
    const sameTimeKey = generateTimestampRecordKey(1731300000000);
    const laterKey = generateTimestampRecordKey(1731300005000);
    for (const generatedKey of [firstKey, sameTimeKey, laterKey])
      expect(generatedKey).toMatch(/^[234567a-z]{13}$/);
    expect(firstKey < sameTimeKey && sameTimeKey < laterKey).toBe(true);
  });

  it("stays monotonic when the clock goes backwards", () => {
    const laterKey = generateTimestampRecordKey(1731300009000);
    const earlierClockKey = generateTimestampRecordKey(1731300001000);
    expect(earlierClockKey > laterKey).toBe(true);
  });

  it("defaults to now", () => {
    expect(generateTimestampRecordKey()).toMatch(/^[234567a-z]{13}$/);
  });
});
