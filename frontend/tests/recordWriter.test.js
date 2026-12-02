import { describe, expect, it, vi } from "vitest";
import { recordWriterFor } from "../src/repoRecords.js";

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
