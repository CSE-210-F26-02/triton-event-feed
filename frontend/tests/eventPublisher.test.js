import { describe, expect, it, vi } from "vitest";
import {
  SAVE_ERROR_MESSAGES,
  createWriteState,
  publishEvent,
  saveErrorMessage,
  unpublishEvent,
} from "../src/eventPublisher.js";
import { NOT_LOGGED_IN_MESSAGE } from "../src/repoRecords.js";

const EVENT_URI = "at://did:plc:host/app.communitymap.event/3kabc";
const RECORD = { name: "Taco Night" };

/**
 * A writer whose record operations the tests can inspect.
 * @returns {object} - the fake writer
 */
const fakeWriter = () => ({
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
      event: { uri: EVENT_URI },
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
        event: { uri: "not-an-at-uri" },
        record: RECORD,
        hashtag: "",
        writeState: createWriteState(),
      }),
    ).rejects.toThrow(TypeError);
  });
});

describe("unpublishEvent", () => {
  it("deletes the record by its key", async () => {
    const writer = fakeWriter();
    await unpublishEvent(writer, { uri: EVENT_URI });
    expect(writer.deleteEvent).toHaveBeenCalledWith("3kabc");
  });

  it("refuses an event without a valid address", async () => {
    await expect(unpublishEvent(fakeWriter(), {})).rejects.toThrow(TypeError);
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

  it("falls back to a generic message for an unknown failure", () => {
    expect(saveErrorMessage(undefined)).toBe("Could not save: unknown error");
  });
});
