/**
 * src/login/accountServerDiscovery.js: finding the PDS of the account a user logs in
 * as (handle → DID → DID document → PDS). The network is a fake.
 */
import { describe, expect, it, vi } from "vitest";
import {
  PDS_SERVICE_ID_SUFFIX,
  PDS_SERVICE_TYPE,
  didDocumentUrl,
  findAccountPds,
  accountFromProfileLink,
  normalizeLoginIdentifier,
  pdsUrlFromDidDocument,
  resolveHandle,
} from "../src/login/accountServerDiscovery.js";
import { jsonResponse } from "./helpers.js";

const ALICE_DID = "did:plc:alice123";
const PDS_URL = "https://pds.example.com";
const PLC_BASE = "https://plc.directory";
const FIRST_RESOLVER = "https://public.api.bsky.app";
const SECOND_RESOLVER = "https://bsky.social";
const resolveUrl = (resolverBase, handle) =>
  `${resolverBase}/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`;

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

/**
 * A fake fetch answering from a URL → reply table (404 for anything else).
 * @param {Record<string, () => object>} routes - the replies, by URL
 * @returns {import('vitest').Mock} - the fake fetch
 */
function fakeNetwork(routes) {
  return vi.fn(async (url) =>
    routes[url] ? routes[url]() : jsonResponse({ error: "NotFound" }, 404),
  );
}

/** The services the lookups ask, over a fake network. */
const servicesOver = (fetchImpl) => ({
  fetchImpl,
  resolverBases: [FIRST_RESOLVER, SECOND_RESOLVER],
  plcBase: PLC_BASE,
});

describe("normalizeLoginIdentifier", () => {
  it("drops surrounding spaces and a leading @", () => {
    expect(normalizeLoginIdentifier(" @alice.test ")).toBe("alice.test");
    expect(normalizeLoginIdentifier("did:plc:x")).toBe("did:plc:x");
  });

  it("takes the handle or DID out of a pasted profile link", () => {
    expect(
      normalizeLoginIdentifier(
        " https://bsky.app/profile/tigerplayspc.bsky.social ",
      ),
    ).toBe("tigerplayspc.bsky.social");
    expect(
      normalizeLoginIdentifier("https://bsky.app/profile/did:plc:x/post/3k"),
    ).toBe("did:plc:x");
    expect(
      normalizeLoginIdentifier("http://deer.social/profile/%40alice.test"),
    ).toBe("alice.test");
  });

  it("leaves other URLs to the login, such as an account server's address", () => {
    expect(normalizeLoginIdentifier("https://bsky.social")).toBe(
      "https://bsky.social",
    );
    expect(accountFromProfileLink("https://bsky.app/search/alice")).toBeNull();
    expect(accountFromProfileLink("https://bsky.app/profile/")).toBeNull();
    expect(accountFromProfileLink("ftp://bsky.app/profile/alice")).toBeNull();
    expect(accountFromProfileLink("alice.bsky.social")).toBeNull();
  });

  it("turns nothing into an empty name", () => {
    expect(normalizeLoginIdentifier(undefined)).toBe("");
    expect(normalizeLoginIdentifier(null)).toBe("");
    expect(normalizeLoginIdentifier("  ")).toBe("");
  });
});

describe("didDocumentUrl", () => {
  it("resolves DID document URLs for plc and web", () => {
    expect(didDocumentUrl("did:plc:x", PLC_BASE)).toBe(
      "https://plc.directory/did:plc:x",
    );
    expect(() => didDocumentUrl("did:plc:x")).toThrow(TypeError);
    expect(didDocumentUrl("did:web:ucsd.edu")).toBe(
      "https://ucsd.edu/.well-known/did.json",
    );
    expect(didDocumentUrl("did:web:localhost%3A3000:u:bob")).toBe(
      "https://localhost:3000/u/bob/did.json",
    );
  });

  it("refuses any other kind of DID", () => {
    expect(() => didDocumentUrl("did:key:z")).toThrow("Unsupported DID method");
    expect(() => didDocumentUrl(undefined, PLC_BASE)).toThrow(
      "Unsupported DID method",
    );
  });
});

describe("pdsUrlFromDidDocument", () => {
  it("finds the PDS service endpoint", () => {
    expect(pdsUrlFromDidDocument(aliceDidDocument)).toBe(PDS_URL);
    expect(pdsUrlFromDidDocument({ service: [] })).toBeNull();
  });

  it("returns null instead of throwing for a malformed DID document", () => {
    for (const didDocument of [
      null,
      "not an object",
      { service: "not a list" },
      { service: [null, 42, { id: 7 }, { id: "#atproto_pds", type: "Other" }] },
    ])
      expect(pdsUrlFromDidDocument(didDocument)).toBeNull();
  });
});

describe("resolveHandle", () => {
  it("asks the first resolver", async () => {
    const fetchMock = fakeNetwork({
      [resolveUrl(FIRST_RESOLVER, "alice.test")]: () =>
        jsonResponse({ did: ALICE_DID }),
    });
    await expect(
      resolveHandle(fetchMock, [FIRST_RESOLVER, SECOND_RESOLVER], "alice.test"),
    ).resolves.toBe(ALICE_DID);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the second resolver", async () => {
    const fetchMock = fakeNetwork({
      [resolveUrl(FIRST_RESOLVER, "alice.test")]: () => {
        throw new TypeError("net");
      },
      [resolveUrl(SECOND_RESOLVER, "alice.test")]: () =>
        jsonResponse({ did: ALICE_DID }),
    });
    await expect(
      resolveHandle(fetchMock, [FIRST_RESOLVER, SECOND_RESOLVER], "alice.test"),
    ).resolves.toBe(ALICE_DID);
  });

  it("reports the last error when no resolver knows the handle", async () => {
    const fetchMock = fakeNetwork({});
    await expect(
      resolveHandle(fetchMock, [FIRST_RESOLVER], "nobody.test"),
    ).rejects.toMatchObject({ status: 404 });
    const answersWithoutDid = fakeNetwork({
      [resolveUrl(FIRST_RESOLVER, "nobody.test")]: () => jsonResponse({}),
    });
    await expect(
      resolveHandle(answersWithoutDid, [FIRST_RESOLVER], "nobody.test"),
    ).rejects.toThrow("Could not resolve handle nobody.test");
  });
});

describe("findAccountPds", () => {
  it("goes handle → DID → DID document → PDS", async () => {
    const fetchMock = fakeNetwork({
      [resolveUrl(FIRST_RESOLVER, "alice.test")]: () =>
        jsonResponse({ did: ALICE_DID }),
      [`${PLC_BASE}/${ALICE_DID}`]: () => jsonResponse(aliceDidDocument),
    });
    await expect(
      findAccountPds(servicesOver(fetchMock), "alice.test"),
    ).resolves.toBe(PDS_URL);
  });

  it("skips the handle lookup for a DID", async () => {
    const fetchMock = fakeNetwork({
      [`${PLC_BASE}/${ALICE_DID}`]: () => jsonResponse(aliceDidDocument),
    });
    await expect(
      findAccountPds(servicesOver(fetchMock), ALICE_DID),
    ).resolves.toBe(PDS_URL);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty name and a DID document without a PDS", async () => {
    const fetchMock = fakeNetwork({
      [`${PLC_BASE}/${ALICE_DID}`]: () => jsonResponse({ id: ALICE_DID }),
    });
    await expect(findAccountPds(servicesOver(fetchMock), "")).rejects.toThrow(
      TypeError,
    );
    await expect(
      findAccountPds(servicesOver(fetchMock), ALICE_DID),
    ).rejects.toThrow("No PDS found in DID document");
  });
});

describe("PDS service constants", () => {
  it("are the DID document id suffix and type the AT Protocol defines", () => {
    expect(PDS_SERVICE_ID_SUFFIX).toBe("#atproto_pds");
    expect(PDS_SERVICE_TYPE).toBe("AtprotoPersonalDataServer");
  });
});
