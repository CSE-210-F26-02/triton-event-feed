/**
 * TEST INFRASTRUCTURE (permanent): the events and groups the `?mock` AppView
 * (stubs/mockApi.js) serves, as plain data. Times are hours from now, so the demo always
 * has something happening soon; mockApi.js turns each event entry into an EventView,
 * and stubs/mockGroups.js each group entry into a group view.
 *
 * The set: one you host (edited, with announcements), one by someone else, one whose
 * record breaks the lexicon (no lat/lng, to preview the best-effort warning), and one
 * that has already ended. Three groups hold them; "you" own Triton Eats, so the compose
 * form offers it. The e2e stories rely on these names, tags and groups.
 * @module stubs/mockEventDefinitions
 */

/**
 * When a mock event happens, in hours from now (negative: in the past).
 * @typedef {object} MockEventTiming
 * @property {number} startsInHours - when it starts
 * @property {number} endsInHours - when it ends
 * @property {number} [updatedInHours] - when its record was last edited (default: when
 *   it was created)
 * @property {{text: string, postedInHours: number}[]} [updates] - its announcements
 */

/**
 * One mock event.
 * @typedef {object} MockEventDefinition
 * @property {string} recordKey - the event record's key
 * @property {boolean} [hostedByDemoAccount] - true: hosted by "you" (the demo DID)
 * @property {string} [authorDid] - the host's DID, when not the demo account
 * @property {string} [groupRecordKey] - the record key of the MOCK_GROUP_DEFINITIONS
 *   entry it belongs to (the group must be owned by the event's host, as the backend
 *   drops a link to anyone else's group)
 * @property {object} recordFields - the EventView fields copied as they are (handle,
 *   name, description, location, tags, sourceUrl)
 * @property {MockEventTiming} timing - when it happens
 */

/**
 * One mock group (#17): a named collection of events, such as a campus club.
 * @typedef {object} MockGroupDefinition
 * @property {string} recordKey - the group record's key
 * @property {boolean} [ownedByDemoAccount] - true: created by "you" (the demo DID)
 * @property {string} [ownerDid] - the creator's DID, when not the demo account
 * @property {string} ownerHandle - the creator's handle
 * @property {string} name - the group's name
 * @property {string} description - what the group is about
 */

/** DIDs of the made-up hosts and group owners. */
const MOCK_ACM_DID = "did:plc:mockacm0000000";
const MOCK_CLUB_DID = "did:plc:mockclub0000000";

/** The handle of the club hosting the last two events. */
const MOCK_CLUB_HANDLE = "sunsetclub.bsky.social";
/** The handle of the ACM chapter hosting Hack Night. */
const MOCK_ACM_HANDLE = "acm.ucsd.edu";
/** The demo account's handle in the mock events and groups. */
const MOCK_DEMO_HANDLE = "you.demo.test";

/** Record keys of the mock groups, which the events below point at. */
const MOCK_GROUP_RECORD_KEYS = Object.freeze({
  tritonEats: "triton-eats",
  acm: "acm-at-ucsd",
  recClub: "rec-club",
});

/** @type {readonly MockGroupDefinition[]} */
export const MOCK_GROUP_DEFINITIONS = Object.freeze([
  {
    recordKey: MOCK_GROUP_RECORD_KEYS.tritonEats,
    ownedByDemoAccount: true,
    ownerHandle: MOCK_DEMO_HANDLE,
    name: "Triton Eats",
    description: "Free food around campus, posted as soon as we hear of it.",
  },
  {
    recordKey: MOCK_GROUP_RECORD_KEYS.acm,
    ownerDid: MOCK_ACM_DID,
    ownerHandle: MOCK_ACM_HANDLE,
    name: "ACM at UCSD",
    description:
      "The UC San Diego chapter of the Association for Computing Machinery.",
  },
  {
    recordKey: MOCK_GROUP_RECORD_KEYS.recClub,
    ownerDid: MOCK_CLUB_DID,
    ownerHandle: MOCK_CLUB_HANDLE,
    name: "Sunset Rec Club",
    description: "Walks, yoga and other ways to get outside.",
  },
]);

/** You host this one: edited an hour ago, with two announcements. */
const TACO_TUESDAY = {
  recordKey: "mock-tacos",
  hostedByDemoAccount: true,
  groupRecordKey: MOCK_GROUP_RECORD_KEYS.tritonEats,
  recordFields: {
    authorHandle: MOCK_DEMO_HANDLE,
    name: "Taco Tuesday at Price Center",
    description:
      "Free tacos for the first 200 students!\nBring your student ID.\n\nVegetarian and vegan options available.",
    location: {
      name: "Price Center Plaza",
      address: "9500 Gilman Dr, La Jolla, CA 92093",
      lat: "32.8797",
      lng: "-117.2362",
    },
    tags: ["food", "free", "social"],
    sourceUrl: "https://example.com/taco-tuesday",
  },
  timing: {
    startsInHours: 2,
    endsInHours: 4,
    updatedInHours: -1, // edited → shows "Updated <time>"
    updates: [
      {
        text: "We're moving to the east side of the plaza.",
        postedInHours: -1,
      },
      { text: "See you there!", postedInHours: -20 },
    ],
  },
};

/** Someone else hosts this one. */
const HACK_NIGHT = {
  recordKey: "mock-hackathon",
  authorDid: MOCK_ACM_DID,
  groupRecordKey: MOCK_GROUP_RECORD_KEYS.acm,
  recordFields: {
    authorHandle: MOCK_ACM_HANDLE,
    name: "ACM Fall Hack Night",
    description: "Build something cool in 6 hours. Pizza provided.",
    location: {
      name: "CSE Building, Room 1202",
      address: "3235 Voigt Dr, La Jolla, CA 92093",
      lat: "32.8818",
      lng: "-117.2335",
    },
    tags: ["tech", "hackathon"],
  },
  timing: { startsInHours: 26, endsInHours: 32 },
};

/** Its record breaks the lexicon (no lat/lng). */
const SUNSET_WALK = {
  recordKey: "mock-sunset",
  authorDid: MOCK_CLUB_DID,
  recordFields: {
    authorHandle: MOCK_CLUB_HANDLE,
    name: "Sunset Walk (meet-up spot TBD)",
    description:
      "Its record has no lat/lng, which the lexicon requires, to preview the " +
      "best-effort “some details may be missing” warning and the no-pin map state.",
    location: { name: "Somewhere near Scripps Pier" },
    tags: ["outdoors"],
  },
  timing: { startsInHours: 50, endsInHours: 52 },
};

/** Already over. */
const MORNING_YOGA = {
  recordKey: "mock-ended",
  authorDid: MOCK_CLUB_DID,
  groupRecordKey: MOCK_GROUP_RECORD_KEYS.recClub,
  recordFields: {
    authorHandle: MOCK_CLUB_HANDLE,
    name: "Morning Yoga (already ended)",
    description: "Previews the “This event has ended” state.",
    location: {
      name: "RIMAC Field",
      address: "9730 Hopkins Dr, La Jolla, CA 92093",
      lat: "32.8854",
      lng: "-117.2400",
    },
    tags: ["fitness"],
  },
  timing: { startsInHours: -5, endsInHours: -4 },
};

/** @type {readonly MockEventDefinition[]} */
export const MOCK_EVENT_DEFINITIONS = Object.freeze([
  TACO_TUESDAY,
  HACK_NIGHT,
  SUNSET_WALK,
  MORNING_YOGA,
]);
