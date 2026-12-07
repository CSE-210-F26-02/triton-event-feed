/**
 * TEST INFRASTRUCTURE (permanent): with `?mock` in the page URL, answer /api/* from
 * in-browser mock data (src/stubs/mockApi.js) and the AT Protocol calls from a fake PDS
 * (src/stubs/mockPds.js), so the UI, including both logins ("Log in with Bluesky" via
 * stubs/mockOAuth.js, and app password) and subscriptions, can be demoed offline and
 * e2e-tested without the backend or a Bluesky account. The Playwright stories for
 * logged-in flows depend on it (CONTRIBUTING.md's user-story table), so keep the fakes in
 * step with the real backend and PDS: the /api/events filters are pinned to the
 * backend's by fixtures/event-query/contract.json (tests/eventQueryMatcher.test.js).
 * Loaded only by dynamic import when `?mock` is present, so the production bundle
 * never carries it.
 * @module mockMode
 */
import { configOrReport } from "./startupProblems.js";

/** The query parameter that turns mock mode on. */
export const MOCK_QUERY_PARAMETER = "mock";

/**
 * Options that change nothing (mock mode off). Exported for pages that never use mock
 * mode, such as the login demo (auth/demo/).
 */
export const REAL_SERVICES = Object.freeze({
  api: {},
  atproto: {},
  createOAuthProvider: null,
  isMock: false,
});

/** A cache that stores nothing, so mock data never mixes into the real cache. */
const NO_CACHE = Object.freeze({ get: () => null, set: () => {} });

/**
 * @typedef {object} MockSetup
 * @property {{fetchImpl?: typeof fetch, cache?: object}} api - extra createApi options
 * @property {{fetchImpl?: typeof fetch}} atproto - extra AppPasswordLogin options
 * @property {((appConfig: object) => object)|null} createOAuthProvider - the mock
 *   "Log in with Bluesky" provider (stubs/mockOAuth.js), or null to use the real one
 * @property {boolean} isMock - whether mock mode is on
 */

/**
 * Whether the page URL asks for mock mode.
 * @param {string} [search] - the page's query string, e.g. "?mock"
 * @returns {boolean} - true when `?mock` is present
 */
export const isMockModeRequested = (search = globalThis.location?.search) =>
  new URLSearchParams(search).has(MOCK_QUERY_PARAMETER);

/**
 * The service overrides for this page: the mocks with `?mock`, otherwise none.
 * The mock config (fake token prefixes) is only read in mock mode.
 * @param {() => import('./config.js').MockConfig} readMockConfig - reads the mock config
 * @param {string} [search] - the page's query string (injected for tests)
 * @returns {Promise<MockSetup|null>} - the overrides; null when the mock config is
 *   invalid (the problem is shown on the page)
 */
export async function mockOptions(readMockConfig, search) {
  if (!isMockModeRequested(search)) return REAL_SERVICES;
  const mockConfig = configOrReport(readMockConfig);
  if (!mockConfig) return null;
  const [
    { createMockFetch },
    { createMockPdsFetch },
    { createMockOAuthProvider },
    { createMockIndex, createJetstreamRelay },
  ] = await Promise.all([
    import("./stubs/mockApi.js"),
    import("./stubs/mockPds.js"),
    import("./stubs/mockOAuth.js"),
    import("./stubs/mockIndexer.js"),
  ]);
  // One fake indexer hears every record change: those saved in the fake PDS by a
  // logged-in account arrive through the fake Jetstream, a moment later as they do
  // for real; those the demo writer posts to the fake backend's dev route are indexed
  // at once, as the real dev route does. The fake backend lists the indexed events.
  const index = createMockIndex();
  const jetstream = createJetstreamRelay({ applyCommit: index.applyCommit });
  globalThis.addEventListener?.("pagehide", jetstream.flush);
  // One fake PDS for both login methods, so either one sees the same account.
  const pdsFetch = createMockPdsFetch({
    tokens: mockConfig.tokenPrefixes,
    onCommit: jetstream.deliver,
  });
  return {
    api: { fetchImpl: createMockFetch({ index }), cache: NO_CACHE },
    atproto: { fetchImpl: pdsFetch },
    createOAuthProvider: () => createMockOAuthProvider({ pdsFetch }),
    isMock: true,
  };
}
