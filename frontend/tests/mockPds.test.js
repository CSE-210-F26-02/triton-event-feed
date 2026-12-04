import { describe, expect, it, vi } from "vitest";
import { recordWriterFor } from "../src/records/accountWriter.js";
import { AppPasswordLogin } from "../src/login/appPasswordLogin.js";
import { buildSubscriptionRecord } from "../src/lexicon/subscriptionSchema.js";
import { pdsUrlFromDidDocument } from "../src/login/accountServerDiscovery.js";
import {
  MOCK_PDS_HANDLES_STORAGE_KEY,
  MOCK_PDS_ORIGIN,
  MOCK_PDS_STORAGE_KEY,
  authorizationHeaderOf,
  createMockPdsFetch,
  createTokenIssuer,
  mockDidForHandle,
} from "../src/stubs/mockPds.js";
import fullEventFixture from "../../fixtures/event/valid/full.json";
import { memoryStorage, testMockConfig } from "./helpers.js";

/** Fake token prefixes, from the shared test env (frontend/.env in the app). */
const TOKENS = (await testMockConfig()).tokenPrefixes;
const PDS_ORIGIN = "https://pds.mock.test";

const EVENT = {
  uri: "at://did:plc:host/app.communitymap.event/3kevt",
  cid: "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy",
};

/** A real AppPasswordLogin talking to the mock PDS. */
function writerOver(local = memoryStorage()) {
  return new AppPasswordLogin({
    plcBase: "https://plc.directory",
    resolverBases: ["https://public.api.bsky.app"],
    fetchImpl: createMockPdsFetch({ tokens: TOKENS, storage: local }),
    storage: memoryStorage(),
  });
}

describe("stubs/mockPds (the ?mock fake PDS, also usable by future e2e tests)", () => {
  it("logs any handle in with any non-empty password", async () => {
    const writer = writerOver();
    expect(
      await writer.login({ handle: "larry.test", password: "anything" }),
    ).toEqual({
      did: mockDidForHandle("larry.test"),
      handle: "larry.test",
    });
  });

  it("rejects an empty password", async () => {
    // AppPasswordLogin refuses an empty password before asking (see
    // appPasswordLogin.test.js), so the fake PDS is asked directly here.
    const pdsFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    const response = await pdsFetch(
      `${PDS_ORIGIN}/xrpc/com.atproto.server.createSession`,
      {
        method: "POST",
        body: JSON.stringify({ identifier: "larry.test", password: "" }),
      },
    );
    expect(response.status).toBe(401);
    expect((await response.json()).message).toBe("Invalid password");
  });

  it("reads the Authorization header from a plain object or a Headers instance", () => {
    const token = "Bearer some-token";
    expect(authorizationHeaderOf({ headers: { Authorization: token } })).toBe(
      token,
    );
    expect(
      authorizationHeaderOf({ headers: new Headers({ authorization: token }) }),
    ).toBe(token);
    expect(authorizationHeaderOf(undefined)).toBe("");
    expect(authorizationHeaderOf({ headers: "not headers" })).toBe("");
  });

  it("answers a refresh with the account's handle, as the lexicon requires", async () => {
    const local = memoryStorage();
    const writer = writerOver(local);
    await writer.login({ handle: "larry.test", password: "pw" });
    const pdsFetch = createMockPdsFetch({ tokens: TOKENS, storage: local });
    const larryDid = mockDidForHandle("larry.test");
    const response = await pdsFetch(
      `${PDS_ORIGIN}/xrpc/com.atproto.server.refreshSession`,
      {
        method: "POST",
        headers: new Headers({
          Authorization: `Bearer ${TOKENS.refreshTokenPrefix}${larryDid}`,
        }),
      },
    );
    expect(await response.json()).toMatchObject({
      did: larryDid,
      handle: "larry.test",
    });
  });

  it("creates, lists and deletes subscription records", async () => {
    const writer = writerOver();
    await writer.login({ handle: "larry.test", password: "pw" });
    const record = buildSubscriptionRecord(EVENT, "2026-11-26T18:00:00.000Z");
    const created = await recordWriterFor(writer).createSubscription(record);
    expect(created.uri).toMatch(
      /^at:\/\/did:plc:mock-larry-test\/app\.communitymap\.subscription\/.+/,
    );
    expect(await recordWriterFor(writer).listSubscriptions()).toEqual([
      { uri: created.uri, cid: created.cid, value: record },
    ]);
    await recordWriterFor(writer).deleteSubscription(
      created.uri.split("/").pop(),
    );
    expect(await recordWriterFor(writer).listSubscriptions()).toEqual([]);
  });

  it("keeps records in storage, so they survive a reload", async () => {
    const local = memoryStorage();
    const firstWriter = writerOver(local);
    await firstWriter.login({ handle: "larry.test", password: "pw" });
    await recordWriterFor(firstWriter).createSubscription(
      buildSubscriptionRecord(EVENT),
    );
    const secondWriter = writerOver(local);
    await secondWriter.login({ handle: "larry.test", password: "pw" });
    expect(
      await recordWriterFor(secondWriter).listSubscriptions(),
    ).toHaveLength(1);
    expect(local.getItem(MOCK_PDS_STORAGE_KEY)).toContain(EVENT.uri);
  });

  it("pages listRecords with limit + cursor", async () => {
    const local = memoryStorage();
    const writer = writerOver(local);
    await writer.login({ handle: "larry.test", password: "pw" });
    for (let index = 0; index < 3; index++)
      await recordWriterFor(writer).createSubscription(
        buildSubscriptionRecord(EVENT),
      );
    const pdsFetch = createMockPdsFetch({ tokens: TOKENS, storage: local });
    const larryDid = mockDidForHandle("larry.test");
    const response = await pdsFetch(
      `https://pds.mock.test/xrpc/com.atproto.repo.listRecords?repo=${larryDid}` +
        "&collection=app.communitymap.subscription&limit=2",
    );
    const page = await response.json();
    expect(page.records).toHaveLength(2);
    expect(page.cursor).toBe("2");
    expect(await recordWriterFor(writer).listSubscriptions()).toHaveLength(3);
  });

  it("refuses writes without the user's token", async () => {
    const pdsFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    const response = await pdsFetch(
      "https://pds.mock.test/xrpc/com.atproto.repo.createRecord",
      {
        method: "POST",
        headers: { Authorization: "Bearer wrong" },
        body: JSON.stringify({
          repo: "did:plc:x",
          collection: "c",
          record: {},
        }),
      },
    );
    expect(response.status).toBe(401);
  });

  it("answers unknown methods with 404 and survives corrupt storage", async () => {
    const local = memoryStorage();
    local.setItem(MOCK_PDS_STORAGE_KEY, "{not json");
    const pdsFetch = createMockPdsFetch({ tokens: TOKENS, storage: local });
    const unknownMethodResponse = await pdsFetch(
      "https://pds.mock.test/xrpc/com.atproto.sync.getRepo",
    );
    expect(unknownMethodResponse.status).toBe(404);
    const writer = writerOver(local);
    await writer.login({ handle: "larry.test", password: "pw" });
    expect(await recordWriterFor(writer).listSubscriptions()).toEqual([]);
  });

  it("issues the tokens configured in .env (prefix + DID)", async () => {
    const pdsFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    const response = await pdsFetch(
      `${PDS_ORIGIN}/xrpc/com.atproto.server.createSession`,
      {
        method: "POST",
        body: JSON.stringify({ identifier: "larry.test", password: "pw" }),
      },
    );
    const larryDid = mockDidForHandle("larry.test");
    expect(await response.json()).toMatchObject({
      accessJwt: `${TOKENS.accessTokenPrefix}${larryDid}`,
      refreshJwt: `${TOKENS.refreshTokenPrefix}${larryDid}`,
    });
  });

  it("refreshes only its own refresh tokens", async () => {
    const pdsFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    const refresh = (token) =>
      pdsFetch(`${PDS_ORIGIN}/xrpc/com.atproto.server.refreshSession`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    const validRefresh = await refresh(`${TOKENS.refreshTokenPrefix}did:plc:x`);
    expect((await validRefresh.json()).did).toBe("did:plc:x");
    for (const invalidToken of [
      `${TOKENS.accessTokenPrefix}did:plc:x`,
      TOKENS.refreshTokenPrefix,
      "anything",
    ])
      expect((await refresh(invalidToken)).status).toBe(401);
  });

  it("refuses to start without token prefixes", () => {
    expect(() => createMockPdsFetch({ storage: memoryStorage() })).toThrow(
      TypeError,
    );
    expect(() => createTokenIssuer({ accessTokenPrefix: "a-" })).toThrow(
      TypeError,
    );
  });
});

describe("stubs/mockPds describeRepo", () => {
  it("answers the handle of an account that has logged in, and 400 otherwise", async () => {
    const pdsFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    await pdsFetch(`${MOCK_PDS_ORIGIN}/xrpc/com.atproto.server.createSession`, {
      method: "POST",
      body: JSON.stringify({ identifier: "larry.test", password: "x" }),
    });
    const known = await pdsFetch(
      `${MOCK_PDS_ORIGIN}/xrpc/com.atproto.repo.describeRepo?repo=${mockDidForHandle("larry.test")}`,
    );
    expect(await known.json()).toEqual({
      did: mockDidForHandle("larry.test"),
      handle: "larry.test",
    });
    const unknown = await pdsFetch(
      `${MOCK_PDS_ORIGIN}/xrpc/com.atproto.repo.describeRepo?repo=did:plc:nobody`,
    );
    expect(unknown.status).toBe(400);
  });
});

describe("stubs/mockPds getServiceAuth", () => {
  it("issues a token stand-in only to a logged-in account", async () => {
    const pdsFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    const url = `${MOCK_PDS_ORIGIN}/xrpc/com.atproto.server.getServiceAuth?aud=did:web:localhost%23triton_notifications&lxm=app.communitymap.getNotifications`;
    const loggedOut = await pdsFetch(url, { headers: {} });
    expect(loggedOut.status).toBe(401);
    const loggedIn = await pdsFetch(url, {
      headers: { Authorization: "Bearer some-access-token" },
    });
    expect((await loggedIn.json()).token).toContain(
      "app.communitymap.getNotifications",
    );
  });
});

describe("mock PDS constants shared with the app", () => {
  it("keeps its storage keys byte-identical to the keys saved before the shared prefix", () => {
    expect(MOCK_PDS_STORAGE_KEY).toBe("cm:mock-pds");
    expect(MOCK_PDS_HANDLES_STORAGE_KEY).toBe("cm:mock-pds-handles");
  });

  it("serves DID documents whose PDS entry the real account server discovery finds", async () => {
    const mockFetch = createMockPdsFetch({
      tokens: TOKENS,
      storage: memoryStorage(),
    });
    const didDocumentResponse = await mockFetch(
      "https://plc.directory/did%3Aplc%3Aalice",
    );
    const didDocument = await didDocumentResponse.json();
    expect(didDocument.service[0]).toMatchObject({
      id: "#atproto_pds",
      type: "AtprotoPersonalDataServer",
    });
    expect(pdsUrlFromDidDocument(didDocument)).toBe(MOCK_PDS_ORIGIN);
  });
});

describe("stubs/mockPds commits (what the fake Jetstream hears)", () => {
  /**
   * Log larry.test in to a fake PDS that reports each record change to a spy.
   * @returns {Promise<{writer: object, onCommit: import("vitest").Mock}>} - the
   *   logged-in record writer and the spy
   */
  async function loggedInWriterWithCommitSpy() {
    const onCommit = vi.fn();
    const login = new AppPasswordLogin({
      plcBase: "https://plc.directory",
      resolverBases: ["https://public.api.bsky.app"],
      fetchImpl: createMockPdsFetch({
        tokens: TOKENS,
        storage: memoryStorage(),
        onCommit,
      }),
      storage: memoryStorage(),
    });
    await login.login({ handle: "larry.test", password: "pw" });
    return { writer: recordWriterFor(login), onCommit };
  }

  it("reports a create, then an update, then a delete, with the author's handle", async () => {
    const { writer, onCommit } = await loggedInWriterWithCommitSpy();
    const created = await writer.createEvent(fullEventFixture.record);
    const recordKey = created.uri.split("/").pop();
    const edited = { ...fullEventFixture.record, description: "Edited" };
    await writer.updateEvent(recordKey, edited);
    await writer.deleteEvent(recordKey);
    const commits = onCommit.mock.calls.map(([message]) => message.commit);
    expect(commits.map((commit) => commit.operation)).toEqual([
      "create",
      "update",
      "delete",
    ]);
    expect(commits[1]).toMatchObject({
      collection: "app.communitymap.event",
      rkey: recordKey,
      record: { description: "Edited" },
    });
    for (const [message, details] of onCommit.mock.calls) {
      expect(message).toMatchObject({
        did: mockDidForHandle("larry.test"),
        kind: "commit",
      });
      expect(details).toEqual({ authorHandle: "larry.test" });
    }
  });
});
