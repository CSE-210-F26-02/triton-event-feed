import { describe, expect, it, vi } from "vitest";
import { EVENT_NSID } from "../src/lexicon/eventSchema.js";
import { GROUP_NSID } from "../src/lexicon/groupSchema.js";
import { LISTENER_NSID } from "../src/lexicon/listenerSchema.js";
import { SUBSCRIPTION_NSID } from "../src/lexicon/subscriptionSchema.js";
import { NOT_LOGGED_IN_MESSAGE } from "../src/accountErrors.js";
import {
  LIST_RECORDS_PAGE_LIMIT,
  createRecordOperations,
  listRecordsPageParameters,
  recordWriterFor,
} from "../src/records/accountWriter.js";

/**
 * A fake logged-in account whose XRPC calls the test can inspect.
 * @returns {object} - an XrpcAccount
 */
const fakeAccount = () => ({
  did: "did:plc:host",
  handle: "host.test",
  postXrpc: vi.fn(async () => ({ uri: "at://x", cid: "c" })),
  getXrpc: vi.fn(async () => ({ records: [] })),
});

describe("recordWriterFor", () => {
  it("is null without an account", () => {
    expect(recordWriterFor(null)).toBeNull();
    expect(recordWriterFor(undefined)).toBeNull();
  });

  it("returns the same writer every time for one account", () => {
    const account = fakeAccount();
    expect(recordWriterFor(account)).toBe(recordWriterFor(account));
    expect(recordWriterFor(fakeAccount())).not.toBe(recordWriterFor(account));
  });

  it("reads the account's identity live", () => {
    const account = fakeAccount();
    const writer = recordWriterFor(account);
    account.handle = "renamed.test";
    expect(writer.did).toBe("did:plc:host");
    expect(writer.handle).toBe("renamed.test");
  });

  it("sends record operations through the account's transport", async () => {
    const account = fakeAccount();
    await recordWriterFor(account).createEvent({ name: "Jam" });
    expect(account.postXrpc.mock.calls[0][0]).toBe(
      "com.atproto.repo.createRecord",
    );
    await recordWriterFor(account).listSubscriptions();
    expect(account.getXrpc).toHaveBeenCalled();
  });

  it("refuses an account without a transport", () => {
    expect(() => recordWriterFor({ did: "did:plc:x" })).toThrow(TypeError);
    expect(() =>
      recordWriterFor({ did: "did:plc:x", postXrpc: () => {} }),
    ).toThrow("getXrpc");
  });
});

/**
 * A fake transport whose calls the test can inspect.
 * @param {string|null} [accountDid] - the logged-in account (null: logged out)
 * @returns {object} - an XrpcTransport
 */
const fakeTransport = (accountDid = "did:plc:host") => ({
  getAccountDid: vi.fn(() => accountDid),
  postXrpc: vi.fn(async () => ({ uri: "at://x", cid: "c" })),
  getXrpc: vi.fn(async () => ({ records: [] })),
});

describe("createRecordOperations", () => {
  it("offers the same operations as before the split", () => {
    expect(Object.keys(createRecordOperations(fakeTransport()))).toEqual([
      "createEvent",
      "updateEvent",
      "deleteEvent",
      "createGroup",
      "createListener",
      "createSubscription",
      "deleteSubscription",
      "listSubscriptions",
    ]);
  });

  it.each(["getAccountDid", "postXrpc", "getXrpc"])(
    "refuses a transport without %s",
    (functionName) => {
      const transport = { ...fakeTransport(), [functionName]: undefined };
      expect(() => createRecordOperations(transport)).toThrow(
        `createRecordOperations needs transport.${functionName}()`,
      );
    },
  );

  it("refuses a missing transport", () => {
    expect(() => createRecordOperations(null)).toThrow(TypeError);
  });

  it("keeps the transport functions it was given", async () => {
    const transport = fakeTransport();
    const operations = createRecordOperations(transport);
    const originalPost = transport.postXrpc;
    transport.postXrpc = vi.fn();
    await operations.createEvent({ name: "Jam" });
    expect(originalPost).toHaveBeenCalledTimes(1);
    expect(transport.postXrpc).not.toHaveBeenCalled();
  });

  it("creates, replaces and deletes events stamped with the event type", async () => {
    const transport = fakeTransport();
    const operations = createRecordOperations(transport);
    await operations.createEvent({ name: "Jam", $type: "wrong" });
    await operations.updateEvent("3k", { name: "Jam 2" });
    const deleted = await operations.deleteEvent("3k");
    expect(transport.postXrpc.mock.calls).toEqual([
      [
        "com.atproto.repo.createRecord",
        {
          repo: "did:plc:host",
          collection: EVENT_NSID,
          record: { name: "Jam", $type: EVENT_NSID },
        },
      ],
      [
        "com.atproto.repo.putRecord",
        {
          repo: "did:plc:host",
          collection: EVENT_NSID,
          rkey: "3k",
          record: { name: "Jam 2", $type: EVENT_NSID },
        },
      ],
      [
        "com.atproto.repo.deleteRecord",
        { repo: "did:plc:host", collection: EVENT_NSID, rkey: "3k" },
      ],
    ]);
    expect(deleted).toEqual({ uri: `at://did:plc:host/${EVENT_NSID}/3k` });
  });

  it("creates a group record in the group collection, stamped with its type", async () => {
    const transport = fakeTransport();
    const groupRecord = {
      $type: "app.example.other",
      name: "UCSD Hiking Club",
      createdAt: "2026-11-26T18:00:00.000Z",
    };
    await createRecordOperations(transport).createGroup(groupRecord);
    const [xrpcMethod, body] = transport.postXrpc.mock.calls[0];
    expect(xrpcMethod).toBe("com.atproto.repo.createRecord");
    expect(body).toEqual({
      repo: "did:plc:host",
      collection: GROUP_NSID,
      record: { ...groupRecord, $type: GROUP_NSID },
    });
  });

  it("creates a listener with a normalized hashtag", async () => {
    const transport = fakeTransport();
    await createRecordOperations(transport).createListener(
      "at://did:plc:host/app.communitymap.event/3k",
      "#Tacos",
    );
    const [xrpcMethod, body] = transport.postXrpc.mock.calls[0];
    expect(xrpcMethod).toBe("com.atproto.repo.createRecord");
    expect(body.collection).toBe(LISTENER_NSID);
    expect(body.record).toMatchObject({
      $type: LISTENER_NSID,
      hashtag: "tacos",
    });
  });

  it("creates and deletes subscriptions", async () => {
    const transport = fakeTransport();
    const operations = createRecordOperations(transport);
    await operations.createSubscription({ subject: {} });
    const deleted = await operations.deleteSubscription("3s");
    expect(transport.postXrpc.mock.calls[0][1].record.$type).toBe(
      SUBSCRIPTION_NSID,
    );
    expect(transport.postXrpc.mock.calls[1][1]).toEqual({
      repo: "did:plc:host",
      collection: SUBSCRIPTION_NSID,
      rkey: "3s",
    });
    expect(deleted.uri).toBe(`at://did:plc:host/${SUBSCRIPTION_NSID}/3s`);
  });

  it("lists every page of subscriptions, following cursors", async () => {
    const transport = fakeTransport();
    transport.getXrpc
      .mockResolvedValueOnce({ records: [{ uri: "a" }], cursor: "page2" })
      .mockResolvedValueOnce({ records: [{ uri: "b" }] });
    const listed = await createRecordOperations(transport).listSubscriptions();
    expect(listed).toEqual([{ uri: "a" }, { uri: "b" }]);
    const [, secondPageParameters] = transport.getXrpc.mock.calls[1];
    expect(secondPageParameters.get("cursor")).toBe("page2");
  });

  it("rejects every operation while logged out, without sending anything", async () => {
    const transport = fakeTransport(null);
    const operations = createRecordOperations(transport);
    await expect(operations.createEvent({})).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
    await expect(operations.updateEvent("3k", {})).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
    await expect(operations.deleteEvent("3k")).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
    await expect(operations.createListener("at://x", "t")).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
    await expect(operations.listSubscriptions()).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
    expect(transport.postXrpc).not.toHaveBeenCalled();
    expect(transport.getXrpc).not.toHaveBeenCalled();
  });
});

describe("listRecordsPageParameters", () => {
  it("asks for a full page, without a cursor on the first page", () => {
    const pageParameters = listRecordsPageParameters(
      "did:plc:host",
      SUBSCRIPTION_NSID,
      undefined,
    );
    expect(Object.fromEntries(pageParameters)).toEqual({
      repo: "did:plc:host",
      collection: SUBSCRIPTION_NSID,
      limit: String(LIST_RECORDS_PAGE_LIMIT),
    });
  });

  it("adds the cursor of the previous page", () => {
    expect(
      listRecordsPageParameters("did:plc:host", SUBSCRIPTION_NSID, "c1").get(
        "cursor",
      ),
    ).toBe("c1");
  });
});
