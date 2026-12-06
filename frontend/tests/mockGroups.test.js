/**
 * The group side of the `?mock` AppView (src/stubs/mockGroups.js and its routes in
 * src/stubs/mockApi.js): the sample groups, the group names on events, and
 * GET /api/groups/records and GET /api/group shaped like the backend's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCommit } from "../src/records/devWriter.js";
import { createMockFetch } from "../src/stubs/mockApi.js";
import { MOCK_GROUP_DEFINITIONS } from "../src/stubs/mockEventDefinitions.js";
import {
  buildMockGroup,
  findGroupView,
  listGroupRecordViews,
  mockGroupReference,
  mockGroups,
  withGroupNames,
} from "../src/stubs/mockGroups.js";
import { MOCK_RECORD_CID } from "../src/stubs/stubConstants.js";
import { memoryStorage } from "./helpers.js";

const DEMO_DID = "did:plc:demo-test";
const CREATED_AT = "2026-11-26T18:00:00.000Z";
const CONTEXT = Object.freeze({ demoDid: DEMO_DID, createdAt: CREATED_AT });
const ACM_GROUP_URI =
  "at://did:plc:mockacm0000000/app.communitymap.group/acm-at-ucsd";

/**
 * GET a mock endpoint and parse its JSON.
 * @param {(url: string, init?: object) => Promise<Response>} mockFetch - the mock
 * @param {string} url - the path and query
 * @returns {Promise<{status: number, body: any}>} - the answer
 */
async function getJson(mockFetch, url) {
  const response = await mockFetch(url);
  return { status: response.status, body: await response.json() };
}

describe("mock group builders", () => {
  it("builds a group view owned by its creator, or by the demo account", () => {
    const [demoOwned, acm] = MOCK_GROUP_DEFINITIONS;
    expect(buildMockGroup(demoOwned, CONTEXT)).toMatchObject({
      uri: `at://${DEMO_DID}/app.communitymap.group/triton-eats`,
      authorDid: DEMO_DID,
      name: "Triton Eats",
      createdAt: CREATED_AT,
    });
    expect(buildMockGroup(acm, CONTEXT)).toEqual({
      uri: ACM_GROUP_URI,
      cid: MOCK_RECORD_CID,
      authorDid: "did:plc:mockacm0000000",
      authorHandle: "acm.ucsd.edu",
      name: "ACM at UCSD",
      description: acm.description,
      createdAt: CREATED_AT,
      indexedAt: CREATED_AT,
      updatedAt: CREATED_AT,
    });
    expect(mockGroups(CONTEXT)).toHaveLength(MOCK_GROUP_DEFINITIONS.length);
  });

  it("links an event to a mock group by record key, and to nothing for an unknown key", () => {
    expect(mockGroupReference("acm-at-ucsd", DEMO_DID)).toEqual({
      uri: ACM_GROUP_URI,
      cid: MOCK_RECORD_CID,
    });
    expect(mockGroupReference("no-such-group", DEMO_DID)).toBeNull();
    expect(mockGroupReference(undefined, DEMO_DID)).toBeNull();
  });

  it("adds each event's group name, null when the group is not indexed", () => {
    const groups = [{ uri: ACM_GROUP_URI, name: "ACM at UCSD" }];
    const events = withGroupNames(
      [
        { uri: "e1", group: { uri: ACM_GROUP_URI } },
        {
          uri: "e2",
          group: { uri: "at://did:plc:x/app.communitymap.group/x" },
        },
        { uri: "e3" },
      ],
      groups,
    );
    expect(events.map((event) => event.groupName)).toEqual([
      "ACM at UCSD",
      null,
      null,
    ]);
  });

  it("lists groups by name, optionally one author's, with event counts", () => {
    const groups = [
      { uri: "at://b/g/2", name: "Zeta", authorDid: "did:plc:b" },
      { uri: "at://a/g/1", name: "Alpha", authorDid: "did:plc:a" },
      { uri: "at://a/g/0", name: "Alpha", authorDid: "did:plc:a" },
    ];
    const events = [{ group: { uri: "at://a/g/1" } }, { group: null }];
    const listed = listGroupRecordViews(groups, events, null);
    expect(listed.map((group) => [group.uri, group.eventCount])).toEqual([
      ["at://a/g/0", 0],
      ["at://a/g/1", 1],
      ["at://b/g/2", 0],
    ]);
    expect(
      listGroupRecordViews(groups, events, "did:plc:b").map(
        (group) => group.uri,
      ),
    ).toEqual(["at://b/g/2"]);
    expect(findGroupView(groups, events, "at://a/g/1").eventCount).toBe(1);
    expect(findGroupView(groups, events, "at://missing")).toBeNull();
  });
});

describe("mock group routes", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    return () => vi.unstubAllGlobals();
  });

  it("gives events their group name and says which NSID groups have", async () => {
    const mockFetch = createMockFetch();
    const { body } = await getJson(mockFetch, "/api/events");
    const hackNight = body.events.find((event) => event.name.includes("Hack"));
    expect(hackNight.groupName).toBe("ACM at UCSD");
    const config = await getJson(mockFetch, "/api/config");
    expect(config.body.groupNsid).toBe("app.communitymap.group");
  });

  it("lists every group, and one author's groups, like the backend", async () => {
    const mockFetch = createMockFetch();
    const all = await getJson(mockFetch, "/api/groups/records");
    expect(all.body.map((group) => group.name)).toEqual([
      "ACM at UCSD",
      "Sunset Rec Club",
      "Triton Eats",
    ]);
    const acm = all.body.find((group) => group.uri === ACM_GROUP_URI);
    expect(acm.eventCount).toBe(1);
    const own = await getJson(
      mockFetch,
      `/api/groups/records?author=${encodeURIComponent("did:plc:mockacm0000000")}`,
    );
    expect(own.body.map((group) => group.uri)).toEqual([ACM_GROUP_URI]);
  });

  it("answers GET /api/group with the group, or the backend's 404", async () => {
    const mockFetch = createMockFetch();
    const found = await getJson(
      mockFetch,
      `/api/group?uri=${encodeURIComponent(ACM_GROUP_URI)}`,
    );
    expect(found.body).toMatchObject({ name: "ACM at UCSD", eventCount: 1 });
    const missing = await getJson(mockFetch, "/api/group?uri=at%3A%2F%2Fnope");
    expect(missing).toEqual({
      status: 404,
      body: { detail: "group not found" },
    });
  });

  it("lists a group created through the dev route", async () => {
    const mockFetch = createMockFetch();
    const groupCommit = buildCommit({
      did: "did:plc:host000000000",
      operation: "create",
      collection: "app.communitymap.group",
      rkey: "3knewgroup",
      record: {
        $type: "app.communitymap.group",
        name: "UCSD Hiking Club",
        createdAt: CREATED_AT,
      },
      cid: MOCK_RECORD_CID,
    });
    await mockFetch("/api/dev/records", {
      method: "POST",
      body: JSON.stringify(groupCommit),
    });
    const { body } = await getJson(mockFetch, "/api/groups/records");
    expect(body.map((group) => group.name)).toContain("UCSD Hiking Club");
  });
});
