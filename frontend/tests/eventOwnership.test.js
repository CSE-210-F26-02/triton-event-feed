import { describe, expect, it } from "vitest";
import {
  ICAL_EVENT_SOURCE,
  NOT_EVENT_AUTHOR_MESSAGES,
  NotEventAuthorError,
  assertEventAuthor,
  isEventAuthor,
} from "../src/records/eventOwnership.js";

const HOST_DID = "did:plc:host";
const OTHER_DID = "did:plc:other";
const HOST_WRITER = Object.freeze({ did: HOST_DID });

/**
 * An event, authored by the host unless overridden.
 * @param {object} [overrides] - fields to replace
 * @returns {object} - the EventView
 */
const hostEvent = (overrides = {}) => ({
  uri: `at://${HOST_DID}/app.communitymap.event/3kabc`,
  authorDid: HOST_DID,
  source: "atproto",
  ...overrides,
});

describe("isEventAuthor", () => {
  it("accepts the author of their own event", () => {
    expect(isEventAuthor(HOST_WRITER, hostEvent())).toBe(true);
  });

  it("rejects another account's event", () => {
    const otherEvent = hostEvent({
      uri: `at://${OTHER_DID}/app.communitymap.event/3kabc`,
      authorDid: OTHER_DID,
    });
    expect(isEventAuthor(HOST_WRITER, otherEvent)).toBe(false);
  });

  it("rejects an event whose reported author and URI disagree", () => {
    expect(
      isEventAuthor(HOST_WRITER, hostEvent({ authorDid: OTHER_DID })),
    ).toBe(false);
    const spoofedUri = hostEvent({
      uri: `at://${OTHER_DID}/app.communitymap.event/3kabc`,
    });
    expect(isEventAuthor(HOST_WRITER, spoofedUri)).toBe(false);
  });

  it("never lets anyone change an iCal import", () => {
    expect(
      isEventAuthor(HOST_WRITER, hostEvent({ source: ICAL_EVENT_SOURCE })),
    ).toBe(false);
  });

  it.each([
    ["no writer", null, hostEvent()],
    ["a writer without a DID", {}, hostEvent()],
    ["a writer with an empty DID", { did: "" }, hostEvent()],
    ["a writer whose DID is not a string", { did: 42 }, hostEvent()],
    ["no event", HOST_WRITER, null],
    ["an event without a URI", HOST_WRITER, hostEvent({ uri: undefined })],
    ["an event with a malformed URI", HOST_WRITER, hostEvent({ uri: "x" })],
  ])("rejects %s", (_label, writer, event) => {
    expect(isEventAuthor(writer, event)).toBe(false);
  });
});

describe("assertEventAuthor", () => {
  it("passes silently for the author", () => {
    expect(() => assertEventAuthor(HOST_WRITER, hostEvent())).not.toThrow();
  });

  it("throws NotEventAuthorError with the given message", () => {
    const otherEvent = hostEvent({ authorDid: OTHER_DID });
    expect(() =>
      assertEventAuthor(
        HOST_WRITER,
        otherEvent,
        NOT_EVENT_AUTHOR_MESSAGES.delete,
      ),
    ).toThrow(NOT_EVENT_AUTHOR_MESSAGES.delete);
  });

  it("defaults to the edit message", () => {
    const error = new NotEventAuthorError();
    expect(error.name).toBe("NotEventAuthorError");
    expect(error.message).toBe(NOT_EVENT_AUTHOR_MESSAGES.edit);
    expect(error).toBeInstanceOf(Error);
  });
});
