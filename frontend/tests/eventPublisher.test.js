import { describe, expect, it, vi } from "vitest";
import {
  SAVE_ERROR_MESSAGES,
  createWriteState,
  publishEvent,
  saveErrorMessage,
  unpublishEvent,
} from "../src/records/eventPublisher.js";
import {
  NOT_EVENT_AUTHOR_MESSAGES,
  NotEventAuthorError,
} from "../src/records/eventOwnership.js";
import { NOT_LOGGED_IN_MESSAGE } from "../src/login/loginMethod.js";

const HOST_DID = "did:plc:host";
const EVENT_URI = `at://${HOST_DID}/app.communitymap.event/3kabc`;
/** The host's own event, as the API returns it. */
const HOST_EVENT = Object.freeze({ uri: EVENT_URI, authorDid: HOST_DID });
const RECORD = { name: "Taco Night" };

/**
 * A writer whose record operations the tests can inspect.
 * @returns {object} - the fake writer
 */
const fakeWriter = () => ({
  did: HOST_DID,
  createEvent: vi.fn(async () => ({ uri: EVENT_URI, cid: "bafy-new" })),
  updateEvent: vi.fn(async () => ({ uri: EVENT_URI, cid: "bafy-edit" })),
  createListener: vi.fn(async () => ({ uri: "at://listener", cid: "c" })),
  deleteEvent: vi.fn(async () => ({ uri: EVENT_URI })),
});

describe("publishEvent", () => {
  it("creates a new event and its listener", async () => {
    const writer = fakeWriter();
    const saved = await publishEvent({
      writer,
      event: null,
      record: RECORD,
      hashtag: "tacos",
      writeState: createWriteState(),
    });
    expect(saved).toEqual({
      uri: EVENT_URI,
      cid: "bafy-new",
      record: RECORD,
      isNew: true,
    });
    expect(writer.createListener).toHaveBeenCalledWith(EVENT_URI, "tacos");
  });

  it("updates an existing event by its record key, without a blank listener", async () => {
    const writer = fakeWriter();
    const saved = await publishEvent({
      writer,
      event: HOST_EVENT,
      record: RECORD,
      hashtag: "  ",
      writeState: createWriteState(),
    });
    expect(writer.updateEvent).toHaveBeenCalledWith("3kabc", RECORD);
    expect(writer.createListener).not.toHaveBeenCalled();
    expect(saved.isNew).toBe(false);
  });

  it("a retry after a failed listener write does not create the event again", async () => {
    const writer = fakeWriter();
    writer.createListener.mockRejectedValueOnce(new TypeError("offline"));
    const writeState = createWriteState();
    const save = { writer, event: null, record: RECORD, hashtag: "tacos" };
    await expect(publishEvent({ ...save, writeState })).rejects.toThrow(
      "offline",
    );
    await publishEvent({ ...save, writeState });
    expect(writer.createEvent).toHaveBeenCalledOnce();
    expect(writer.createListener).toHaveBeenCalledTimes(2);
    await publishEvent({ ...save, writeState });
    expect(writer.createListener).toHaveBeenCalledTimes(2);
  });

  it("refuses to edit an event without a valid address", async () => {
    await expect(
      publishEvent({
        writer: fakeWriter(),
        event: { uri: "not-an-at-uri", authorDid: HOST_DID },
        record: RECORD,
        hashtag: "",
        writeState: createWriteState(),
      }),
    ).rejects.toThrow(NotEventAuthorError);
  });

  it("refuses to edit someone else's event, without writing", async () => {
    const writer = fakeWriter();
    const otherHostsEvent = {
      uri: "at://did:plc:other/app.communitymap.event/3kabc",
      authorDid: "did:plc:other",
    };
    await expect(
      publishEvent({
        writer,
        event: otherHostsEvent,
        record: RECORD,
        hashtag: "",
        writeState: createWriteState(),
      }),
    ).rejects.toThrow(NOT_EVENT_AUTHOR_MESSAGES.edit);
    expect(writer.updateEvent).not.toHaveBeenCalled();
  });
});

describe("unpublishEvent", () => {
  it("deletes the record by its key", async () => {
    const writer = fakeWriter();
    await unpublishEvent(writer, HOST_EVENT);
    expect(writer.deleteEvent).toHaveBeenCalledWith("3kabc");
  });

  it("refuses an event without a valid address", async () => {
    await expect(unpublishEvent(fakeWriter(), {})).rejects.toThrow(
      NotEventAuthorError,
    );
  });

  it("refuses to delete an event whose URI names another account", async () => {
    const writer = fakeWriter();
    const spoofedEvent = {
      uri: "at://did:plc:other/app.communitymap.event/3kabc",
      authorDid: HOST_DID,
    };
    await expect(unpublishEvent(writer, spoofedEvent)).rejects.toThrow(
      NOT_EVENT_AUTHOR_MESSAGES.delete,
    );
    expect(writer.deleteEvent).not.toHaveBeenCalled();
  });
});

describe("saveErrorMessage", () => {
  it("asks to log in again when the writer has no session", () => {
    expect(saveErrorMessage(new Error(NOT_LOGGED_IN_MESSAGE))).toBe(
      SAVE_ERROR_MESSAGES.sessionExpired,
    );
    expect(saveErrorMessage({ error: "AuthenticationRequired" })).toBe(
      SAVE_ERROR_MESSAGES.sessionExpired,
    );
  });

  it("shows the authorship message as is", () => {
    expect(saveErrorMessage(new NotEventAuthorError())).toBe(
      NOT_EVENT_AUTHOR_MESSAGES.edit,
    );
  });

  it("falls back to a generic message for an unknown failure", () => {
    expect(saveErrorMessage(undefined)).toBe("Could not save: unknown error");
  });
});
