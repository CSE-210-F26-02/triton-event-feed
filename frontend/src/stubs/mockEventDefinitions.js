/**
 * TEST INFRASTRUCTURE (permanent): the events the `?mock` AppView (stubs/mockApi.js)
 * serves, as plain data. Times are hours from now, so the demo always has something
 * happening soon; mockApi.js turns each entry into an EventView.
 *
 * The set: one you host (edited, with announcements), one by someone else, one whose
 * record breaks the lexicon (no lat/lng, to preview the best-effort warning), and one
 * that has already ended. The e2e stories rely on these names, tags and groups.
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
 * @property {{ownerDid: string, recordKey: string}} [group] - the group it belongs to
 * @property {object} recordFields - the EventView fields copied as they are (handle,
 *   name, description, location, tags, sourceUrl)
 * @property {MockEventTiming} timing - when it happens
 */

/** DIDs of the made-up hosts and group owners. */
const MOCK_ACM_DID = "did:plc:mockacm0000000";
const MOCK_CLUB_DID = "did:plc:mockclub0000000";
const MOCK_EATS_DID = "did:plc:mockeats0000000";

/** The handle of the club hosting the last two events. */
const MOCK_CLUB_HANDLE = "sunsetclub.bsky.social";

/** You host this one: edited an hour ago, with two announcements. */
const TACO_TUESDAY = {
  recordKey: "mock-tacos",
  hostedByDemoAccount: true,
  group: { ownerDid: MOCK_EATS_DID, recordKey: "triton-eats" },
  recordFields: {
    authorHandle: "you.demo.test",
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
  group: { ownerDid: MOCK_ACM_DID, recordKey: "acm-at-ucsd" },
  recordFields: {
    authorHandle: "acm.ucsd.edu",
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
  group: { ownerDid: MOCK_CLUB_DID, recordKey: "rec-club" },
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
