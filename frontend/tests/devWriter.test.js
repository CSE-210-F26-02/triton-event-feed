import { describe, expect, it, vi } from "vitest";
import { cidForLex } from "@atproto/lex-cbor";
import {
  DEMO_DID_STORAGE_KEY,
  buildCommit,
  createDevWriter,
  recordCid,
} from "../src/records/devWriter.js";
import { validateSubscription } from "../src/lexicon/validateSubscription.js";
import { buildSubscriptionRecord } from "../src/lexicon/subscriptionSchema.js";
import { memoryStorage } from "./helpers.js";

describe("dev writer", () => {
  it("posts Jetstream-shaped create commits with a persisted fake DID", async () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const storage = memoryStorage();
    const writer = createDevWriter({ api, storage });
    expect(writer.did).toMatch(/^did:plc:demo-[a-z2-7]+$/);
    expect(createDevWriter({ api, storage }).did).toBe(writer.did);

    const response = await writer.createEvent({
      name: "Jam",
      createdAt: "2026-11-11T00:00:00Z",
    });
    const postedCommit = api.postDevRecord.mock.calls[0][0];
    expect(postedCommit).toEqual({
      did: writer.did,
      time_us: expect.any(Number),
      kind: "commit",
      commit: {
        operation: "create",
        collection: "app.communitymap.event",
        rkey: expect.stringMatching(/^[234567a-z]{13}$/),
        cid: expect.stringMatching(/^bafy/),
        record: {
          $type: "app.communitymap.event",
          name: "Jam",
          createdAt: "2026-11-11T00:00:00Z",
        },
      },
    });
    expect(response.uri).toBe(
      `at://${writer.did}/app.communitymap.event/${postedCommit.commit.rkey}`,
    );
  });

  it("update keeps rkey; delete has no record/cid; listener uses listener collection", async () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const writer = createDevWriter({ api, storage: memoryStorage() });
    await writer.updateEvent("3kabc", { name: "n" });
    await writer.deleteEvent("3kabc");
    await writer.createListener("at://x/app.communitymap.event/3kabc", "Tag");
    const [updateCommit, deleteCommit, listenerCommit] =
      api.postDevRecord.mock.calls.map((call) => call[0].commit);
    expect(updateCommit).toMatchObject({
      operation: "update",
      rkey: "3kabc",
      record: { name: "n" },
    });
    expect(deleteCommit).toEqual({
      operation: "delete",
      collection: "app.communitymap.event",
      rkey: "3kabc",
    });
    expect(listenerCommit).toMatchObject({
      operation: "create",
      collection: "app.communitymap.listener",
      record: {
        subject: "at://x/app.communitymap.event/3kabc",
        hashtag: "tag",
      },
    });
  });

  it("creates a group as a create commit in the group collection", async () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const writer = createDevWriter({ api, storage: memoryStorage() });
    const response = await writer.createGroup({
      name: "UCSD Hiking Club",
      createdAt: "2026-11-26T18:00:00.000Z",
    });
    const { commit } = api.postDevRecord.mock.calls[0][0];
    expect(commit).toMatchObject({
      operation: "create",
      collection: "app.communitymap.group",
      rkey: expect.stringMatching(/^[234567a-z]{13}$/),
      cid: expect.stringMatching(/^bafy/),
      record: { $type: "app.communitymap.group", name: "UCSD Hiking Club" },
    });
    expect(response).toEqual({
      uri: `at://${writer.did}/app.communitymap.group/${commit.rkey}`,
      cid: commit.cid,
    });
  });

  it("buildCommit uses microsecond time", () => {
    expect(
      buildCommit({
        did: "d",
        operation: "delete",
        collection: "c",
        rkey: "r",
        nowMs: 1731300000000,
      }).time_us,
    ).toBe(1731300000000000);
  });

  it("gives records the real CID a PDS would, so subscriptions to them validate", async () => {
    const record = { $type: "app.communitymap.event", name: "Jam" };
    const cid = await recordCid(record);
    expect(cid).toMatch(/^bafyrei[a-z2-7]+$/);
    expect(cid).toBe((await cidForLex(record)).toString()); // the library's own CID
    expect(await recordCid({ ...record })).toBe(cid); // same content, same CID
    expect(await recordCid({ ...record, name: "Jam 2" })).not.toBe(cid);

    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const writer = createDevWriter({ api, storage: memoryStorage() });
    const saved = await writer.createEvent({
      name: "Jam",
      createdAt: "2026-11-11T00:00:00Z",
    });
    expect(api.postDevRecord.mock.calls[0][0].commit.cid).toBe(saved.cid);
    const subscription = buildSubscriptionRecord(
      saved,
      new Date().toISOString(),
    );
    expect(validateSubscription(subscription)).toEqual({ ok: true });
  });

  it("refuses an api without postDevRecord", () => {
    expect(() =>
      createDevWriter({ api: {}, storage: memoryStorage() }),
    ).toThrow("postDevRecord");
    expect(() => createDevWriter({ storage: memoryStorage() })).toThrow(
      TypeError,
    );
  });

  it("reports itself as the logged-out demo writer", () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const writer = createDevWriter({ api, storage: memoryStorage() });
    expect(writer).toMatchObject({
      kind: "dev",
      handle: "demo",
      loggedIn: false,
    });
  });

  it("still works when storage is unavailable (a new demo id each time)", () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const writer = createDevWriter({ api, storage: null });
    expect(writer.did).toMatch(/^did:plc:demo-[a-z2-7]{12}$/);
  });

  it("keeps a demo id that was already saved", () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    const storage = memoryStorage();
    storage.setItem("cm:demo-did", "did:plc:demo-saved");
    expect(createDevWriter({ api, storage }).did).toBe("did:plc:demo-saved");
  });

  it("buildCommit keeps the record and CID on creates and updates", () => {
    const commit = buildCommit({
      did: "did:plc:demo-x",
      operation: "update",
      collection: "app.communitymap.event",
      rkey: "3k",
      record: { name: "n" },
      cid: "bafyrei-test",
      nowMs: 1.9,
    });
    expect(commit).toEqual({
      did: "did:plc:demo-x",
      time_us: 1000,
      kind: "commit",
      commit: {
        operation: "update",
        collection: "app.communitymap.event",
        rkey: "3k",
        cid: "bafyrei-test",
        record: { name: "n" },
      },
    });
  });

  it("deletes carry no CID", async () => {
    const api = { postDevRecord: vi.fn(async () => ({ ok: true })) };
    await createDevWriter({ api, storage: memoryStorage() }).deleteEvent("3k");
    expect(api.postDevRecord.mock.calls[0][0].commit).not.toHaveProperty("cid");
  });
});

describe("DEMO_DID_STORAGE_KEY", () => {
  it("stays byte-identical to the key saved before it used the shared prefix", () => {
    expect(DEMO_DID_STORAGE_KEY).toBe("cm:demo-did");
  });
});
