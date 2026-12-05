import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INDEXER_RECONCILE_DELAY_MS } from "../src/appConnections.js";
import { buildCommit } from "../src/records/devWriter.js";
import {
  applyIndexedChanges,
  applyIndexedGroupChanges,
  createJetstreamRelay,
  createMockIndex,
  indexChange,
  indexedGroupView,
  MOCK_INDEX_STORAGE_KEY,
  MOCK_JETSTREAM_DELIVERY_DELAY_MS,
} from "../src/stubs/mockIndexer.js";
import fullFixture from "../../fixtures/event/valid/full.json";
import { memoryStorage } from "./helpers.js";

const HOST_DID = "did:plc:host000000000";
const EVENT_NSID = "app.communitymap.event";
const RECORD_KEY = "3kevent";
const EVENT_URI = `at://${HOST_DID}/${EVENT_NSID}/${RECORD_KEY}`;
const FIRST_SAVE = Date.parse("2026-12-01T10:00:00.000Z");
const SECOND_SAVE = Date.parse("2026-12-01T11:00:00.000Z");
const { record: VALID_RECORD } = fullFixture;
/** The fixture's record without its group (its group belongs to another account). */
const { group: _foreignGroup, ...RECORD_WITHOUT_GROUP } = VALID_RECORD;
const GROUP_NSID = "app.communitymap.group";
const GROUP_RECORD_KEY = "3kgroup";
const GROUP_URI = `at://${HOST_DID}/${GROUP_NSID}/${GROUP_RECORD_KEY}`;
const GROUP_RECORD = Object.freeze({
  $type: GROUP_NSID,
  name: " UCSD Hiking Club ",
  description: " Weekly hikes. ",
  createdAt: "2026-11-26T18:00:00.000Z",
});

/**
 * A Jetstream-shaped commit about the test group.
 * @param {"create"|"update"|"delete"} operation - the change
 * @param {object} [record] - the record (creates and updates)
 * @returns {object} - the message
 */
const groupCommit = (operation, record = GROUP_RECORD) =>
  buildCommit({
    did: HOST_DID,
    operation,
    collection: GROUP_NSID,
    rkey: GROUP_RECORD_KEY,
    record,
    cid: "bafy-group",
  });

/**
 * A Jetstream-shaped commit about the test event.
 * @param {"create"|"update"|"delete"} operation - the change
 * @param {object} [record] - the record (creates and updates)
 * @returns {object} - the message
 */
const eventCommit = (operation, record = VALID_RECORD) =>
  buildCommit({
    did: HOST_DID,
    operation,
    collection: EVENT_NSID,
    rkey: RECORD_KEY,
    record,
    cid: "bafy-test",
  });

/**
 * A sample EventView with the test event's URI, as stubs/mockApi.js builds them.
 * @returns {object} - the sample
 */
const sampleView = () => ({
  uri: EVENT_URI,
  authorDid: HOST_DID,
  authorHandle: "host.test",
  name: "Sample name",
  description: "Sample description",
  group: { uri: "at://did:plc:g/app.communitymap.group/g", cid: "bafy" },
  indexedAt: "2026-11-01T00:00:00.000Z",
  updates: [{ text: "Sample update", createdAt: "2026-11-02T00:00:00.000Z" }],
});

/**
 * An index over fresh storage whose clock returns each time in turn.
 * @param {number[]} times - the clock's answers, in order
 * @returns {{index: ReturnType<typeof createMockIndex>, storage: Storage}} - the index
 */
function indexWithClock(times) {
  const storage = memoryStorage();
  const clock = [...times];
  const index = createMockIndex({ storage, now: () => clock.shift() });
  return { index, storage };
}

describe("indexChange (what one commit changes)", () => {
  const context = {
    nowIso: "2026-12-01T10:00:00.000Z",
    authorHandle: null,
    previous: () => undefined,
  };

  it("indexes a created event with the commit's record, CID and author", () => {
    // The fixture's group belongs to another account, so (like the backend) the index
    // drops it: only a group's creator may add events to it.
    expect(indexChange(eventCommit("create"), context)).toEqual({
      uri: EVENT_URI,
      entry: {
        record: RECORD_WITHOUT_GROUP,
        cid: "bafy-test",
        authorDid: HOST_DID,
        authorHandle: null,
        indexedAt: context.nowIso,
        updatedAt: context.nowIso,
      },
    });
  });

  it("keeps a group link to the author's own group record only", () => {
    const ownGroup = { uri: GROUP_URI, cid: VALID_RECORD.group.cid };
    const notAGroup = { uri: EVENT_URI, cid: VALID_RECORD.group.cid };
    const indexedRecord = (group) =>
      indexChange(eventCommit("create", { ...VALID_RECORD, group }), context)
        .entry.record;
    expect(indexedRecord(ownGroup).group).toEqual(ownGroup);
    expect(indexedRecord(notAGroup)).not.toHaveProperty("group");
    expect(
      indexChange(eventCommit("create", RECORD_WITHOUT_GROUP), context).entry
        .record,
    ).toEqual(RECORD_WITHOUT_GROUP);
  });

  it("indexes a group record, and skips one the group lexicon rejects", () => {
    expect(indexChange(groupCommit("create"), context)).toEqual({
      uri: GROUP_URI,
      entry: {
        record: GROUP_RECORD,
        cid: "bafy-group",
        authorDid: HOST_DID,
        authorHandle: null,
        indexedAt: context.nowIso,
        updatedAt: context.nowIso,
      },
    });
    const blankName = groupCommit("create", { ...GROUP_RECORD, name: "  " });
    expect(indexChange(blankName, context)).toBeNull();
  });

  it("records a delete with no record", () => {
    expect(indexChange(eventCommit("delete"), context).entry).toMatchObject({
      record: null,
      cid: null,
    });
  });

  it("skips what the backend skips: other record types, invalid records, odd messages", () => {
    const subscription = {
      ...eventCommit("create"),
      commit: {
        ...eventCommit("create").commit,
        collection: "app.communitymap.subscription",
      },
    };
    const invalid = eventCommit("create", { ...VALID_RECORD, name: "" });
    const unknownOperation = {
      ...eventCommit("create"),
      commit: { ...eventCommit("create").commit, operation: "rename" },
    };
    for (const message of [
      subscription,
      invalid,
      unknownOperation,
      { ...eventCommit("create"), kind: "identity" },
      { ...eventCommit("create"), did: 42 },
      null,
      "commit",
    ])
      expect(indexChange(message, context)).toBeNull();
  });
});

describe("applyIndexedChanges (the events the fake AppView lists)", () => {
  const edited = {
    record: { ...VALID_RECORD, description: "Edited description" },
    cid: "bafy-edited",
    authorDid: HOST_DID,
    authorHandle: null,
    indexedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T11:00:00.000Z",
  };

  it("replaces an edited sample, keeping its first-indexed time, announcements and handle", () => {
    const [event] = applyIndexedChanges([sampleView()], {
      [EVENT_URI]: edited,
    });
    expect(event).toMatchObject({
      uri: EVENT_URI,
      description: "Edited description",
      cid: "bafy-edited",
      authorHandle: "host.test",
      indexedAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-12-01T11:00:00.000Z",
      updates: sampleView().updates,
    });
    expect(event).not.toHaveProperty("$type");
  });

  it("drops fields the edited record no longer has", () => {
    const { group: _group, ...recordWithoutGroup } = edited.record;
    const [event] = applyIndexedChanges([sampleView()], {
      [EVENT_URI]: { ...edited, record: recordWithoutGroup },
    });
    expect(event).not.toHaveProperty("group");
  });

  it("removes a deleted sample and adds new events after the samples", () => {
    const other = { ...sampleView(), uri: "at://did:plc:other/x/1" };
    const newUri = `at://${HOST_DID}/${EVENT_NSID}/3knew`;
    const events = applyIndexedChanges([sampleView(), other], {
      [EVENT_URI]: { ...edited, record: null },
      [newUri]: edited,
    });
    expect(events.map((event) => event.uri)).toEqual([other.uri, newUri]);
    expect(events[1]).toMatchObject({ updates: [], tags: VALID_RECORD.tags });
  });
});

describe("group views (the groups the fake AppView lists)", () => {
  const entry = {
    record: GROUP_RECORD,
    cid: "bafy-group",
    authorDid: HOST_DID,
    authorHandle: "host.test",
    indexedAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T11:00:00.000Z",
  };

  it("indexedGroupView trims the name and description like the backend", () => {
    expect(indexedGroupView(GROUP_URI, entry, undefined)).toEqual({
      uri: GROUP_URI,
      cid: "bafy-group",
      authorDid: HOST_DID,
      authorHandle: "host.test",
      name: "UCSD Hiking Club",
      description: "Weekly hikes.",
      createdAt: GROUP_RECORD.createdAt,
      indexedAt: entry.indexedAt,
      updatedAt: entry.updatedAt,
    });
    const { description: _description, ...recordWithoutDescription } =
      GROUP_RECORD;
    const replaced = {
      indexedAt: "2026-01-01T00:00:00.000Z",
      authorHandle: "x",
    };
    const view = indexedGroupView(
      GROUP_URI,
      { ...entry, authorHandle: null, record: recordWithoutDescription },
      replaced,
    );
    expect(view).toMatchObject({
      description: "",
      authorHandle: "x",
      indexedAt: replaced.indexedAt,
    });
  });

  it("applyIndexedGroupChanges adds new groups and ignores event entries", () => {
    const sampleGroup = { uri: "at://did:plc:s/app.communitymap.group/s" };
    const entries = {
      [GROUP_URI]: entry,
      [EVENT_URI]: { ...entry, record: VALID_RECORD },
      [sampleGroup.uri]: { ...entry, record: null },
    };
    const groups = applyIndexedGroupChanges([sampleGroup], entries);
    expect(groups.map((group) => group.uri)).toEqual([GROUP_URI]);
  });

  it("applyIndexedChanges ignores group entries", () => {
    expect(applyIndexedChanges([], { [GROUP_URI]: entry })).toEqual([]);
  });
});

describe("createMockIndex", () => {
  it("lists a saved edit, and keeps the time the event was first indexed", () => {
    const { index } = indexWithClock([FIRST_SAVE, SECOND_SAVE]);
    expect(index.applyCommit(eventCommit("create"))).toBe(true);
    const edit = { ...VALID_RECORD, description: "New text" };
    expect(index.applyCommit(eventCommit("update", edit))).toBe(true);
    const [event] = index.eventsWith([]);
    expect(event).toMatchObject({
      description: "New text",
      indexedAt: new Date(FIRST_SAVE).toISOString(),
      updatedAt: new Date(SECOND_SAVE).toISOString(),
    });
  });

  it("remembers the author's handle when the sender knows it", () => {
    const { index } = indexWithClock([FIRST_SAVE, SECOND_SAVE]);
    index.applyCommit(eventCommit("create"), { authorHandle: "host.test" });
    index.applyCommit(eventCommit("update"));
    expect(index.eventsWith([])[0].authorHandle).toBe("host.test");
  });

  it("lists a created group beside the sample groups, apart from the events", () => {
    const { index } = indexWithClock([FIRST_SAVE]);
    expect(index.applyCommit(groupCommit("create"))).toBe(true);
    expect(index.groupsWith([]).map((group) => group.name)).toEqual([
      "UCSD Hiking Club",
    ]);
    expect(index.eventsWith([])).toEqual([]);
  });

  it("keeps the changes in storage, so a new page load lists them too", () => {
    const { index, storage } = indexWithClock([FIRST_SAVE]);
    index.applyCommit(eventCommit("create"));
    const reloaded = createMockIndex({ storage, now: () => SECOND_SAVE });
    expect(reloaded.eventsWith([]).map((event) => event.uri)).toEqual([
      EVENT_URI,
    ]);
  });

  it("ignores a skipped commit and survives unreadable storage", () => {
    const { index, storage } = indexWithClock([FIRST_SAVE]);
    expect(index.applyCommit(eventCommit("create", { name: "no times" }))).toBe(
      false,
    );
    expect(storage.getItem(MOCK_INDEX_STORAGE_KEY)).toBeNull();
    for (const stored of ["{not json", "[1, 2]"]) {
      storage.setItem(MOCK_INDEX_STORAGE_KEY, stored);
      expect(index.eventsWith([sampleView()])).toEqual([sampleView()]);
    }
  });
});

describe("createJetstreamRelay (the fake Jetstream's delivery delay)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers before the app re-reads a saved event, as real Jetstream usually does", () => {
    expect(MOCK_JETSTREAM_DELIVERY_DELAY_MS).toBeGreaterThan(0);
    expect(MOCK_JETSTREAM_DELIVERY_DELAY_MS).toBeLessThan(
      INDEXER_RECONCILE_DELAY_MS,
    );
  });

  it("hands each commit to the index only after the delay", () => {
    const applyCommit = vi.fn();
    const relay = createJetstreamRelay({ applyCommit });
    const details = { authorHandle: "host.test" };
    const message = eventCommit("create");
    relay.deliver(message, details);
    vi.advanceTimersByTime(MOCK_JETSTREAM_DELIVERY_DELAY_MS - 1);
    expect(applyCommit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(applyCommit).toHaveBeenCalledExactlyOnceWith(message, details);
  });

  it("flush delivers every waiting commit now, in order, and never twice", () => {
    const applyCommit = vi.fn();
    const relay = createJetstreamRelay({ applyCommit });
    relay.deliver(eventCommit("create"), {});
    relay.deliver(eventCommit("delete"), {});
    relay.flush();
    expect(
      applyCommit.mock.calls.map(([message]) => message.commit.operation),
    ).toEqual(["create", "delete"]);
    vi.runAllTimers();
    relay.flush();
    expect(applyCommit).toHaveBeenCalledTimes(2);
  });

  it("a new event saved through the relay reaches the index's event list", () => {
    const { index } = indexWithClock([FIRST_SAVE]);
    const relay = createJetstreamRelay({ applyCommit: index.applyCommit });
    relay.deliver(eventCommit("create"), {});
    expect(index.eventsWith([])).toEqual([]);
    vi.advanceTimersByTime(MOCK_JETSTREAM_DELIVERY_DELAY_MS);
    expect(index.eventsWith([]).map((event) => event.uri)).toEqual([EVENT_URI]);
  });

  it("refuses to start without somewhere to deliver to", () => {
    expect(() => createJetstreamRelay({ applyCommit: null })).toThrow(
      TypeError,
    );
  });
});
