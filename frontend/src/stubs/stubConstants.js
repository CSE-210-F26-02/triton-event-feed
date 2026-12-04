/**
 * TEST INFRASTRUCTURE (permanent): values that more than one `?mock` stand-in uses
 * (stubs/mockApi.js, stubs/mockPds.js, stubs/mockOAuth.js), defined once so the fakes
 * cannot drift apart.
 * @module stubs/stubConstants
 */

/**
 * A well-formed CID (the version fingerprint of a record) for every mock record, event
 * and group strongRef. Real PDSes compute it from the record's content; the fakes never
 * resolve it. The same value as fixtures/event/valid/full.json, so the lexicon accepts
 * it and subscriptions can copy it.
 */
export const MOCK_RECORD_CID =
  "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy";

/** The HTTP status codes the fakes answer with. */
export const HTTP_STATUS = Object.freeze({
  OK: 200,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  UNPROCESSABLE_CONTENT: 422,
});

/** A leading "@" people type before a handle ("@you.demo.test"); handles have none. */
export const LEADING_AT_SIGN = /^@/;

/** The status the AppView would compute for a mock event; the app re-checks "ended" itself. */
export const MOCK_EVENT_STATUS = "upcoming";

/** Where every mock event says it came from (an AT Protocol record). */
export const MOCK_EVENT_SOURCE = "atproto";

/** Milliseconds in one hour, for mock times placed relative to now. */
export const MILLISECONDS_PER_HOUR = 3_600_000;
