/**
 * AppPasswordLogin (src/login/appPasswordLogin.js): app-password login on
 * @atproto/lex-password-session, with the account's PDS found by
 * accountServerDiscovery.js. The network is a fake answering real Response objects;
 * the session is kept in an in-memory sessionStorage.
 */
import { describe, expect, it, vi } from "vitest";
import {
  LIST_RECORDS_MAX_PAGES,
  recordWriterFor,
} from "../src/records/accountWriter.js";
import {
  APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE,
  AppPasswordLogin,
  DEV_LOGIN_NOTICE,
  PASSWORD_SESSION_EXPIRED_MESSAGE,
} from "../src/login/appPasswordLogin.js";
import { XrpcError } from "../src/xrpc/xrpcRequests.js";
import {
  APP_PASSWORDS_SETTINGS_URL,
  LOGIN_FAILURE_MESSAGES,
  LoginError,
} from "../src/login/loginFailures.js";
import { NOT_LOGGED_IN_MESSAGE } from "../src/accountErrors.js";
import { SESSION_EXPIRED_ERROR } from "../src/login/loginMethod.js";
import { APP_PASSWORD_SESSION_KEY } from "../src/login/savedLoginHints.js";
import {
  SUBSCRIPTION_NSID,
  buildSubscriptionRecord,
} from "../src/lexicon/subscriptionSchema.js";
import { buildEventRecord } from "../src/records/eventRecord.js";
import { memoryStorage } from "./helpers.js";

/** AT Protocol service URLs, as the app config provides them (see TEST_ENV). */
const SERVICES = Object.freeze({
  plcBase: "https://plc.directory",
  resolverBases: ["https://public.api.bsky.app", "https://bsky.social"],
});

const ALICE_DID = "did:plc:alice123";
const PDS_URL = "https://pds.example.com";
const RESOLVE_URL =
  "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=alice.test";
const CREATE_SESSION_URL = `${PDS_URL}/xrpc/com.atproto.server.createSession`;
const REFRESH_SESSION_URL = `${PDS_URL}/xrpc/com.atproto.server.refreshSession`;
const DELETE_SESSION_URL = `${PDS_URL}/xrpc/com.atproto.server.deleteSession`;
const CREATE_RECORD_URL = `${PDS_URL}/xrpc/com.atproto.repo.createRecord`;

const aliceDidDocument = {
  id: ALICE_DID,
  service: [
    {
      id: "#atproto_pds",
      type: "AtprotoPersonalDataServer",
      serviceEndpoint: `${PDS_URL}/`,
    },
  ],
};

/** The session a PDS opens for alice (createSession's reply). */
const ALICE_SESSION = Object.freeze({
  did: ALICE_DID,
  handle: "alice.test",
  accessJwt: "A1",
  refreshJwt: "R1",
});

/**
 * A real JSON Response, as a PDS sends it (the session library reads its headers).
 * @param {object} body - the JSON content
 * @param {number} [status] - HTTP status
 * @returns {Response} - the response
 */
const pdsResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * A fake fetch answering from a URL → reply table (404 for anything else). The session
 * library sends URL objects, which index the table by their text.
 * @param {Record<string, () => Response>} [overrides] - replace or add replies
 * @returns {import('vitest').Mock} - the fake fetch
 */
function fakeNetwork(overrides = {}) {
  const routes = {
    [RESOLVE_URL]: () => pdsResponse({ did: ALICE_DID }),
    [`https://plc.directory/${ALICE_DID}`]: () => pdsResponse(aliceDidDocument),
    [CREATE_SESSION_URL]: () => pdsResponse(ALICE_SESSION),
    [CREATE_RECORD_URL]: () =>
      pdsResponse({
        uri: `at://${ALICE_DID}/app.communitymap.event/3kxyz`,
        cid: "bafyc",
      }),
    [`${PDS_URL}/xrpc/com.atproto.repo.putRecord`]: () =>
      pdsResponse({ uri: "u", cid: "c" }),
    [`${PDS_URL}/xrpc/com.atproto.repo.deleteRecord`]: () => pdsResponse({}),
    [DELETE_SESSION_URL]: () => new Response(null, { status: 200 }),
    ...overrides,
  };
  return vi.fn(async (url) => {
    const route = routes[String(url)];
    if (!route) return pdsResponse({ error: "NotFound" }, 404);
    return route();
  });
}

/** The URL of every request a fake fetch received, as text. */
const requestedUrls = (fetchMock) =>
  fetchMock.mock.calls.map(([url]) => String(url));

/** The decoded JSON body of one request. */
const body = (call) => JSON.parse(call[1].body);

/** The Authorization header of one request (plain object or Headers). */
const authorizationOf = (call) =>
  new Headers(call[1].headers).get("authorization");

/**
 * An AppPasswordLogin over a fake network.
 * @param {{fetchImpl?: Function, storage?: Storage, onSessionExpired?: Function}}
 *   [options] - replace any dependency
 * @returns {AppPasswordLogin} - the login method, logged out
 */
const createLogin = (options = {}) =>
  new AppPasswordLogin({
    ...SERVICES,
    fetchImpl: fakeNetwork(),
    storage: memoryStorage(),
    ...options,
  });

describe("AppPasswordLogin: setup", () => {
  it.each([
    ["no options", undefined],
    ["no PLC directory", { resolverBases: SERVICES.resolverBases }],
    ["no resolvers", { plcBase: SERVICES.plcBase }],
    ["an empty resolver list", { ...SERVICES, resolverBases: [] }],
    ["a blank resolver", { ...SERVICES, resolverBases: [""] }],
    ["a fetch that is not a function", { ...SERVICES, fetchImpl: "fetch" }],
    [
      "an onSessionExpired that is not a function",
      { ...SERVICES, onSessionExpired: "toast" },
    ],
  ])("refuses to start with %s (config comes from .env)", (_label, options) => {
    expect(() => new AppPasswordLogin(options)).toThrow(TypeError);
  });

  it("resumes a session saved in this tab, without any request", () => {
    const storage = memoryStorage();
    storage.setItem(
      APP_PASSWORD_SESSION_KEY,
      JSON.stringify({ ...ALICE_SESSION, pds: PDS_URL }),
    );
    const fetchMock = fakeNetwork();
    const login = createLogin({ fetchImpl: fetchMock, storage });
    expect(login.loggedIn).toBe(true);
    expect(login.did).toBe(ALICE_DID);
    expect(login.handle).toBe("alice.test");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["unreadable JSON", "{not json"],
    ["an incomplete session", JSON.stringify({ did: ALICE_DID })],
    ["a session without its PDS", JSON.stringify(ALICE_SESSION)],
  ])("ignores %s in storage", (_label, savedValue) => {
    const storage = memoryStorage();
    storage.setItem(APP_PASSWORD_SESSION_KEY, savedValue);
    expect(createLogin({ storage }).loggedIn).toBe(false);
  });
});

describe("AppPasswordLogin: login and logout", () => {
  it("login: resolveHandle → DID doc → createSession, persisted to sessionStorage", async () => {
    const fetchMock = fakeNetwork();
    const storage = memoryStorage();
    const login = createLogin({ fetchImpl: fetchMock, storage });
    expect(
      await login.login({ handle: "@alice.test", password: "app-pw" }),
    ).toEqual({
      did: ALICE_DID,
      handle: "alice.test",
    });
    expect(requestedUrls(fetchMock)).toEqual([
      RESOLVE_URL,
      `https://plc.directory/${ALICE_DID}`,
      CREATE_SESSION_URL,
    ]);
    expect(body(fetchMock.mock.calls[2])).toEqual({
      identifier: "alice.test",
      password: "app-pw",
    });
    expect(login.did).toBe(ALICE_DID);
    // Saved in the same shape as before, and only the fields the app needs.
    expect(JSON.parse(storage.getItem(APP_PASSWORD_SESSION_KEY))).toEqual({
      ...ALICE_SESSION,
      pds: PDS_URL,
    });
    // restored by a new instance from the same sessionStorage
    expect(createLogin({ fetchImpl: fetchMock, storage }).loggedIn).toBe(true);
  });

  it("falls back to the second resolver", async () => {
    const fetchMock = fakeNetwork({
      [RESOLVE_URL]: () => {
        throw new TypeError("net");
      },
      "https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=alice.test":
        () => pdsResponse({ did: ALICE_DID }),
    });
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    expect(login.did).toBe(ALICE_DID);
  });

  it("refuses an empty handle or password before sending anything", async () => {
    const fetchMock = fakeNetwork();
    const login = createLogin({ fetchImpl: fetchMock });
    for (const credentials of [
      { handle: "alice.test", password: "" },
      { handle: " @ ", password: "pw" },
      undefined,
    ])
      await expect(login.login(credentials)).rejects.toThrow(
        APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE,
      );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains a refused login, keeping the PDS's XrpcError as the cause", async () => {
    const fetchMock = fakeNetwork({
      [CREATE_SESSION_URL]: () =>
        pdsResponse(
          {
            error: "AuthenticationRequired",
            message: "Invalid identifier or password",
          },
          401,
        ),
    });
    const login = createLogin({ fetchImpl: fetchMock });
    const refusal = await login
      .login({ handle: "alice.test", password: "bad" })
      .catch((error) => error);
    expect(refusal).toBeInstanceOf(LoginError);
    expect(refusal.message).toBe(LOGIN_FAILURE_MESSAGES.wrongPassword);
    expect(refusal.cause).toBeInstanceOf(XrpcError);
    expect(refusal.cause).toMatchObject({
      status: 401,
      message: "Invalid identifier or password",
    });
    expect(login.loggedIn).toBe(false);
  });

  it("logout forgets the session and ends it on the PDS with the refresh token", async () => {
    const fetchMock = fakeNetwork();
    const storage = memoryStorage();
    const login = createLogin({ fetchImpl: fetchMock, storage });
    await login.login({ handle: "alice.test", password: "pw" });
    await login.logout();
    expect(login.loggedIn).toBe(false);
    expect(login.did).toBeNull();
    expect(storage.getItem(APP_PASSWORD_SESSION_KEY)).toBeNull();
    const deleteCall = fetchMock.mock.calls.at(-1);
    expect(String(deleteCall[0])).toBe(DELETE_SESSION_URL);
    expect(authorizationOf(deleteCall)).toBe("Bearer R1");
  });

  it("logout still logs out here when the PDS cannot be reached", async () => {
    const fetchMock = fakeNetwork({
      [DELETE_SESSION_URL]: () => {
        throw new TypeError("offline");
      },
    });
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await expect(login.logout()).resolves.toBeUndefined();
    expect(login.loggedIn).toBe(false);
  });
});

describe("AppPasswordLogin: writes and token refresh", () => {
  it("createEvent sends a lexicon-exact createRecord payload with bearer auth", async () => {
    const fetchMock = fakeNetwork();
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    const record = buildEventRecord({
      name: "Jam",
      startsAt: "2026-11-12T18:00:00.000Z",
      endsAt: "2026-11-12T20:00:00.000Z",
      locationName: "Geisel",
      lat: 32.88,
      lng: -117.23,
      tags: "study",
    });
    const response = await recordWriterFor(login).createEvent(record);
    expect(response.uri).toBe(`at://${ALICE_DID}/app.communitymap.event/3kxyz`);
    const call = fetchMock.mock.calls.at(-1);
    expect(authorizationOf(call)).toBe("Bearer A1");
    expect(body(call)).toEqual({
      repo: ALICE_DID,
      collection: "app.communitymap.event",
      record: {
        $type: "app.communitymap.event",
        name: "Jam",
        startsAt: "2026-11-12T18:00:00.000Z",
        endsAt: "2026-11-12T20:00:00.000Z",
        location: { name: "Geisel", lat: "32.88", lng: "-117.23" },
        tags: ["study"],
        createdAt: record.createdAt,
      },
    });
  });

  it("updateEvent uses putRecord with rkey; deleteEvent uses deleteRecord; createListener", async () => {
    const fetchMock = fakeNetwork();
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await recordWriterFor(login).updateEvent("3kxyz", { name: "n" });
    expect(body(fetchMock.mock.calls.at(-1))).toMatchObject({
      repo: ALICE_DID,
      collection: "app.communitymap.event",
      rkey: "3kxyz",
      record: { $type: "app.communitymap.event", name: "n" },
    });
    expect(await recordWriterFor(login).deleteEvent("3kxyz")).toEqual({
      uri: `at://${ALICE_DID}/app.communitymap.event/3kxyz`,
    });
    expect(body(fetchMock.mock.calls.at(-1))).toEqual({
      repo: ALICE_DID,
      collection: "app.communitymap.event",
      rkey: "3kxyz",
    });
    await recordWriterFor(login).createListener(
      `at://${ALICE_DID}/app.communitymap.event/3kxyz`,
      "#StudyJam",
    );
    const listenerRequest = body(fetchMock.mock.calls.at(-1));
    expect(listenerRequest.collection).toBe("app.communitymap.listener");
    expect(listenerRequest.record).toEqual({
      $type: "app.communitymap.listener",
      subject: `at://${ALICE_DID}/app.communitymap.event/3kxyz`,
      hashtag: "studyjam",
      createdAt: listenerRequest.record.createdAt,
    });
  });

  it("refreshes the session on ExpiredToken, retries once and saves the new tokens", async () => {
    let isFirstCall = true;
    const fetchMock = fakeNetwork({
      [CREATE_RECORD_URL]: () => {
        if (isFirstCall) {
          isFirstCall = false;
          return pdsResponse(
            { error: "ExpiredToken", message: "Token has expired" },
            401,
          );
        }
        return pdsResponse({ uri: "u2", cid: "c2" });
      },
      // A complete reply (with didDoc and emailConfirmed), as a real PDS sends it.
      [REFRESH_SESSION_URL]: () =>
        pdsResponse({
          ...ALICE_SESSION,
          accessJwt: "A2",
          refreshJwt: "R2",
          didDoc: aliceDidDocument,
          emailConfirmed: true,
        }),
    });
    const storage = memoryStorage();
    const login = createLogin({ fetchImpl: fetchMock, storage });
    await login.login({ handle: "alice.test", password: "pw" });
    expect(await recordWriterFor(login).createEvent({ name: "x" })).toEqual({
      uri: "u2",
      cid: "c2",
    });
    expect(requestedUrls(fetchMock).slice(3)).toEqual([
      CREATE_RECORD_URL,
      REFRESH_SESSION_URL,
      CREATE_RECORD_URL,
    ]);
    expect(authorizationOf(fetchMock.mock.calls[4])).toBe("Bearer R1");
    expect(authorizationOf(fetchMock.mock.calls[5])).toBe("Bearer A2");
    expect(JSON.parse(storage.getItem(APP_PASSWORD_SESSION_KEY))).toMatchObject(
      { accessJwt: "A2", refreshJwt: "R2", pds: PDS_URL },
    );
  });

  it("ends the session when the refresh token is refused too", async () => {
    const onSessionExpired = vi.fn();
    const fetchMock = fakeNetwork({
      [CREATE_RECORD_URL]: () => pdsResponse({ error: "ExpiredToken" }, 400),
      [REFRESH_SESSION_URL]: () => pdsResponse({ error: "ExpiredToken" }, 400),
    });
    const storage = memoryStorage();
    const login = createLogin({
      fetchImpl: fetchMock,
      storage,
      onSessionExpired,
    });
    await login.login({ handle: "alice.test", password: "pw" });
    const write = recordWriterFor(login).createEvent({ name: "x" });
    await expect(write).rejects.toThrow(PASSWORD_SESSION_EXPIRED_MESSAGE);
    await expect(write).rejects.toMatchObject({ error: SESSION_EXPIRED_ERROR });
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    expect(login.loggedIn).toBe(false);
    expect(storage.getItem(APP_PASSWORD_SESSION_KEY)).toBeNull();
  });

  it("keeps the session when the refresh fails for another reason", async () => {
    const onSessionExpired = vi.fn();
    const fetchMock = fakeNetwork({
      [CREATE_RECORD_URL]: () =>
        pdsResponse({ error: "ExpiredToken", message: "expired" }, 400),
      [REFRESH_SESSION_URL]: () =>
        pdsResponse({ error: "InternalServerError" }, 500),
    });
    const login = createLogin({ fetchImpl: fetchMock, onSessionExpired });
    await login.login({ handle: "alice.test", password: "pw" });
    await expect(
      recordWriterFor(login).createEvent({ name: "x" }),
    ).rejects.toMatchObject({ name: "XrpcError", status: 400 });
    expect(onSessionExpired).not.toHaveBeenCalled();
    expect(login.loggedIn).toBe(true);
  });

  it("surfaces a refused write as an XrpcError", async () => {
    const fetchMock = fakeNetwork({
      [CREATE_RECORD_URL]: () =>
        pdsResponse({ error: "InvalidRecord", message: "Bad record" }, 400),
    });
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await expect(
      login.postXrpc("com.atproto.repo.createRecord", {}),
    ).rejects.toMatchObject({ name: "XrpcError", error: "InvalidRecord" });
  });

  it("refuses to send while logged out", async () => {
    const login = createLogin();
    await expect(login.postXrpc("x", {})).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
    await expect(login.getXrpc("x", new URLSearchParams())).rejects.toThrow(
      NOT_LOGGED_IN_MESSAGE,
    );
  });
});

/** The PDS URL of a getServiceAuth read for our notifications backend. */
const SERVICE_AUTH_URL =
  `${PDS_URL}/xrpc/com.atproto.server.getServiceAuth?` +
  "aud=did%3Aweb%3Abackend.test&lxm=app.communitymap.getNotifications";

/** The query parameters of that read. */
const serviceAuthParams = () =>
  new URLSearchParams({
    aud: "did:web:backend.test",
    lxm: "app.communitymap.getNotifications",
  });

describe("AppPasswordLogin: authenticated reads (service auth)", () => {
  it("sends the read through the session, with the access token", async () => {
    const fetchMock = fakeNetwork({
      [SERVICE_AUTH_URL]: () => pdsResponse({ token: "service.jwt" }),
    });
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await expect(
      login.getAuthenticatedXrpc(
        "com.atproto.server.getServiceAuth",
        serviceAuthParams(),
      ),
    ).resolves.toEqual({ token: "service.jwt" });
    const call = fetchMock.mock.calls.at(-1);
    expect(String(call[0])).toBe(SERVICE_AUTH_URL);
    expect(call[1].method).toBe("GET");
    expect(authorizationOf(call)).toBe("Bearer A1");
  });

  it("refreshes an expired access token once and retries, like a write", async () => {
    let isFirstCall = true;
    const fetchMock = fakeNetwork({
      [SERVICE_AUTH_URL]: () => {
        if (!isFirstCall) return pdsResponse({ token: "service.jwt" });
        isFirstCall = false;
        return pdsResponse({ error: "ExpiredToken" }, 400);
      },
      [REFRESH_SESSION_URL]: () =>
        pdsResponse({ ...ALICE_SESSION, accessJwt: "A2", refreshJwt: "R2" }),
    });
    const storage = memoryStorage();
    const login = createLogin({ fetchImpl: fetchMock, storage });
    await login.login({ handle: "alice.test", password: "pw" });
    await login.getAuthenticatedXrpc(
      "com.atproto.server.getServiceAuth",
      serviceAuthParams(),
    );
    expect(authorizationOf(fetchMock.mock.calls.at(-1))).toBe("Bearer A2");
    expect(JSON.parse(storage.getItem(APP_PASSWORD_SESSION_KEY))).toMatchObject(
      { accessJwt: "A2" },
    );
  });

  it("surfaces a refused read as an XrpcError", async () => {
    const fetchMock = fakeNetwork({
      [SERVICE_AUTH_URL]: () =>
        pdsResponse({ error: "BadExpiration", message: "Too long" }, 400),
    });
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await expect(
      login.getAuthenticatedXrpc(
        "com.atproto.server.getServiceAuth",
        serviceAuthParams(),
      ),
    ).rejects.toMatchObject({ name: "XrpcError", error: "BadExpiration" });
  });

  it.each([
    ["", serviceAuthParams()],
    [null, serviceAuthParams()],
    ["com.atproto.server.getServiceAuth", "aud=x"],
    ["com.atproto.server.getServiceAuth", null],
  ])(
    "refuses a malformed request (%j, %j) before sending it",
    async (xrpcMethod, params) => {
      const fetchMock = fakeNetwork();
      const login = createLogin({ fetchImpl: fetchMock });
      await login.login({ handle: "alice.test", password: "pw" });
      const requestsBefore = fetchMock.mock.calls.length;
      await expect(
        login.getAuthenticatedXrpc(xrpcMethod, params),
      ).rejects.toThrow(TypeError);
      expect(fetchMock.mock.calls).toHaveLength(requestsBefore);
    },
  );

  it("leaves every other read unauthenticated", async () => {
    const fetchMock = fakeNetwork({
      [SERVICE_AUTH_URL]: () => pdsResponse({ ok: true }),
    });
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await login.getXrpc(
      "com.atproto.server.getServiceAuth",
      serviceAuthParams(),
    );
    expect(authorizationOf(fetchMock.mock.calls.at(-1))).toBeNull();
  });
});

describe("AppPasswordLogin: subscriptions (#19)", () => {
  const EVENT = {
    uri: "at://did:plc:host/app.communitymap.event/3kevt",
    cid: "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy",
  };
  const listUrl = (cursor) =>
    `${PDS_URL}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(ALICE_DID)}` +
    `&collection=${SUBSCRIPTION_NSID}&limit=100${cursor ? `&cursor=${cursor}` : ""}`;

  /**
   * A logged-in AppPasswordLogin over fakeNetwork(routes), with the login's requests
   * cleared from the fake fetch.
   * @param {Record<string, () => Response>} [routes] - extra replies
   * @returns {Promise<{fetchMock: import('vitest').Mock, login: AppPasswordLogin}>}
   */
  async function loggedIn(routes = {}) {
    const fetchMock = fakeNetwork(routes);
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    fetchMock.mockClear();
    return { fetchMock, login };
  }

  it("createSubscription publishes the record to the subscription collection", async () => {
    const { fetchMock, login } = await loggedIn();
    const record = buildSubscriptionRecord(EVENT, "2026-11-26T18:00:00.000Z");
    await recordWriterFor(login).createSubscription(record);
    const [url] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(CREATE_RECORD_URL);
    expect(authorizationOf(fetchMock.mock.calls[0])).toBe("Bearer A1");
    expect(body(fetchMock.mock.calls[0])).toEqual({
      repo: ALICE_DID,
      collection: SUBSCRIPTION_NSID,
      record,
    });
  });

  it("deleteSubscription uses deleteRecord with the record key", async () => {
    const { fetchMock, login } = await loggedIn();
    expect(await recordWriterFor(login).deleteSubscription("3ksub")).toEqual({
      uri: `at://${ALICE_DID}/${SUBSCRIPTION_NSID}/3ksub`,
    });
    expect(body(fetchMock.mock.calls[0])).toEqual({
      repo: ALICE_DID,
      collection: SUBSCRIPTION_NSID,
      rkey: "3ksub",
    });
  });

  it("listSubscriptions follows cursors and sends no token (public read)", async () => {
    const page = (recordKey) => ({
      uri: `at://${ALICE_DID}/${SUBSCRIPTION_NSID}/${recordKey}`,
    });
    const { fetchMock, login } = await loggedIn({
      [listUrl()]: () => pdsResponse({ records: [page(1)], cursor: "c1" }),
      [listUrl("c1")]: () => pdsResponse({ records: [page(2)] }),
    });
    expect(await recordWriterFor(login).listSubscriptions()).toEqual([
      page(1),
      page(2),
    ]);
    expect(requestedUrls(fetchMock)).toEqual([listUrl(), listUrl("c1")]);
    expect(authorizationOf(fetchMock.mock.calls[0])).toBeNull();
  });

  it("listSubscriptions stops on a repeated cursor and tolerates missing records", async () => {
    const { fetchMock, login } = await loggedIn({
      [listUrl()]: () => pdsResponse({ cursor: "same" }),
      [listUrl("same")]: () => pdsResponse({ records: "nope", cursor: "same" }),
    });
    expect(await recordWriterFor(login).listSubscriptions()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("listSubscriptions gives up after LIST_RECORDS_MAX_PAGES pages", async () => {
    let pagesServed = 0;
    const network = fakeNetwork();
    const fetchMock = vi.fn(async (url, init) =>
      String(url).includes("listRecords")
        ? pdsResponse({ records: [], cursor: `c${pagesServed++}` })
        : network(url, init),
    );
    const login = createLogin({ fetchImpl: fetchMock });
    await login.login({ handle: "alice.test", password: "pw" });
    await recordWriterFor(login).listSubscriptions();
    expect(pagesServed).toBe(LIST_RECORDS_MAX_PAGES);
  });

  it("listSubscriptions surfaces PDS errors", async () => {
    const { login } = await loggedIn({
      [listUrl()]: () => pdsResponse({ error: "InvalidRequest" }, 400),
    });
    await expect(
      recordWriterFor(login).listSubscriptions(),
    ).rejects.toMatchObject({
      status: 400,
    });
  });

  it("subscription methods refuse when logged out", async () => {
    const login = createLogin();
    await expect(recordWriterFor(login).listSubscriptions()).rejects.toThrow(
      "Not logged in",
    );
    await expect(recordWriterFor(login).createSubscription({})).rejects.toThrow(
      "Not logged in",
    );
    await expect(
      recordWriterFor(login).deleteSubscription("x"),
    ).rejects.toThrow("Not logged in");
  });
});

describe("AppPasswordLogin: login failures say what to do (#3)", () => {
  const PLC_URL = `https://plc.directory/${ALICE_DID}`;
  const SECOND_RESOLVE_URL =
    "https://bsky.social/xrpc/com.atproto.identity.resolveHandle?handle=alice.test";

  /**
   * A route that fails the way an unreachable server does (fetch rejects).
   * @returns {never} - always throws
   */
  const unreachable = () => {
    throw new TypeError("Failed to fetch");
  };

  /**
   * A route that answers an XRPC error.
   * @param {number} status - HTTP status
   * @param {string} error - XRPC error name
   * @returns {() => Response} - the route
   */
  const refusal = (status, error) => () =>
    pdsResponse({ error, message: `${error} from the server` }, status);

  /**
   * Log in over a fake network with some routes replaced.
   * @param {Record<string, () => Response>} overrides - replaced routes
   * @returns {Promise<{error: unknown, login: AppPasswordLogin}>} - the failure
   */
  async function failedLogin(overrides) {
    const login = createLogin({ fetchImpl: fakeNetwork(overrides) });
    const error = await login
      .login({ handle: "alice.test", password: "pw" })
      .then(
        () => null,
        (thrown) => thrown,
      );
    return { error, login };
  }

  it.each([
    [
      "an unknown handle",
      {
        [RESOLVE_URL]: refusal(400, "InvalidRequest"),
        [SECOND_RESOLVE_URL]: refusal(400, "InvalidRequest"),
      },
      "handleNotFound",
    ],
    [
      "unreachable handle resolvers",
      { [RESOLVE_URL]: unreachable, [SECOND_RESOLVE_URL]: unreachable },
      "directoryUnreachable",
    ],
    [
      "a PLC directory that is down",
      { [PLC_URL]: refusal(503, "ServiceUnavailable") },
      "directoryUnreachable",
    ],
    [
      "rate-limited handle resolvers",
      {
        [RESOLVE_URL]: refusal(429, "RateLimitExceeded"),
        [SECOND_RESOLVE_URL]: refusal(429, "RateLimitExceeded"),
      },
      "rateLimited",
    ],
    [
      "a rate-limited PDS",
      { [CREATE_SESSION_URL]: refusal(429, "RateLimitExceeded") },
      "rateLimited",
    ],
    [
      "a DID document without a PDS",
      { [PLC_URL]: () => pdsResponse({ id: ALICE_DID, service: [] }) },
      "noPds",
    ],
    [
      "an unreachable PDS",
      { [CREATE_SESSION_URL]: unreachable },
      "pdsUnreachable",
    ],
    [
      "a PDS that is down",
      { [CREATE_SESSION_URL]: refusal(502, "UpstreamFailure") },
      "pdsUnreachable",
    ],
    [
      "a wrong app password",
      { [CREATE_SESSION_URL]: refusal(401, "AuthenticationRequired") },
      "wrongPassword",
    ],
    [
      "a main password (the PDS asks for an email code)",
      { [CREATE_SESSION_URL]: refusal(401, "AuthFactorTokenRequired") },
      "needsAppPassword",
    ],
  ])("%s", async (_case, overrides, code) => {
    const { error, login } = await failedLogin(overrides);
    expect(error).toBeInstanceOf(LoginError);
    expect(error.code).toBe(code);
    expect(error.message).toBe(LOGIN_FAILURE_MESSAGES[code]);
    expect(login.loggedIn).toBe(false);
  });

  it("passes any other refusal through unchanged", async () => {
    const { error } = await failedLogin({
      [CREATE_SESSION_URL]: refusal(400, "AccountTakedown"),
    });
    expect(error).not.toBeInstanceOf(LoginError);
    expect(error).toMatchObject({ status: 400, error: "AccountTakedown" });
  });

  it("never saves the password, even when the login fails", async () => {
    const storage = memoryStorage();
    const login = createLogin({
      fetchImpl: fakeNetwork({
        [CREATE_SESSION_URL]: refusal(401, "AuthenticationRequired"),
      }),
      storage,
    });
    await login
      .login({ handle: "alice.test", password: "secret-pw" })
      .catch(() => {});
    const storedValues = Array.from(
      { length: storage.length },
      (_unused, index) => storage.getItem(storage.key(index)),
    );
    expect(storedValues.join(" ")).not.toContain("secret-pw");
    expect(storage.getItem(APP_PASSWORD_SESSION_KEY)).toBeNull();
  });

  it("links the password hint to Bluesky's app password settings", () => {
    const passwordField = createLogin().form.fields.find(
      (field) => field.name === "password",
    );
    expect(passwordField.hintLink.href).toBe(APP_PASSWORDS_SETTINGS_URL);
  });

  it("says app passwords are a temporary dev login until OAuth", () => {
    expect(createLogin().form.notice).toBe(DEV_LOGIN_NOTICE);
    expect(DEV_LOGIN_NOTICE).toMatch(/^Dev login: .*temporary.*OAuth/);
  });
});
