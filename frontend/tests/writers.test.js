import { describe, expect, it } from "vitest";
import { createWriters } from "../src/records/writers.js";

/** A logged-in account: an identity plus an XRPC transport (like a LoginMethod). */
const HOST = {
  did: "did:plc:host",
  handle: "host.test",
  postXrpc: async () => ({}),
  getXrpc: async () => ({}),
};
const DEV_WRITER = { did: "did:plc:demo" };

describe("writers", () => {
  it("uses the logged-in account first, then the demo writer", () => {
    let account = null;
    const writers = createWriters({ getAccount: () => account });
    expect(writers.current()).toBeNull();
    expect(writers.isDemoMode).toBe(false);
    writers.enableDemoMode(DEV_WRITER);
    expect(writers.isDemoMode).toBe(true);
    expect(writers.current()).toBe(DEV_WRITER);
    account = HOST;
    expect(writers.current().did).toBe(HOST.did);
    expect(writers.current().handle).toBe(HOST.handle);
    expect(typeof writers.current().createEvent).toBe("function");
  });

  it("accountWriter never falls back to the demo writer", () => {
    let account = null;
    const writers = createWriters({ getAccount: () => account });
    writers.enableDemoMode(DEV_WRITER);
    expect(writers.accountWriter()).toBeNull();
    account = HOST;
    expect(writers.accountWriter()).toBe(writers.current());
  });

  it("lets only the author edit, and never iCal imports", () => {
    const writers = createWriters({ getAccount: () => HOST });
    const hostEvent = (overrides = {}) => ({
      uri: `at://${HOST.did}/app.communitymap.event/3kabc`,
      authorDid: HOST.did,
      source: "atproto",
      ...overrides,
    });
    expect(writers.canEdit(hostEvent())).toBe(true);
    expect(writers.canEdit(hostEvent({ authorDid: "did:plc:other" }))).toBe(
      false,
    );
    expect(writers.canEdit(hostEvent({ source: "ical" }))).toBe(false);
    expect(
      writers.canEdit(
        hostEvent({ uri: "at://did:plc:other/app.communitymap.event/3kabc" }),
      ),
    ).toBe(false);
    expect(writers.canEdit(null)).toBe(false);
  });

  it("nobody can edit while logged out outside demo mode", () => {
    const writers = createWriters({ getAccount: () => null });
    expect(
      writers.canEdit({
        uri: `at://${HOST.did}/app.communitymap.event/3kabc`,
        authorDid: HOST.did,
      }),
    ).toBe(false);
  });

  it("refuses a missing getAccount", () => {
    expect(() => createWriters({})).toThrow(TypeError);
  });
});
