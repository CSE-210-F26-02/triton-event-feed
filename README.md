# Triton Event Feed

Campus events on the AT Protocol. Students browse a feed of events near UCSD, filter by tag or org, and subscribe to get live updates. Hosts post events with their Bluesky account, so the data lives in their own PDS and not in our database.

**Status:** working prototype. It has backend and frontend unit tests and Playwright user-story tests, and CI (`.github/workflows/ci.yml`) runs all of them on every pull request.

## Run it

```bash
python3 -m venv .venv && .venv/bin/pip install --require-hashes -r backend/requirements-dev.lock
(cd frontend && npm ci && cp .env.example .env && npm run build)   # -> frontend/dist
cd backend
cp .env.example .env                                   # then edit; every variable is explained
../.venv/bin/python seed.py                            # 12 sample UCSD events
DEV_MODE=true ../.venv/bin/uvicorn main:create_app --factory --reload
# or: ../.venv/bin/python main.py   (listens on API_HOST:API_PORT from .env)
# open http://localhost:8000   (API docs: /docs)
```

FastAPI serves the built frontend in `frontend/dist`, so rebuild (`npm run build` in `frontend/`) after frontend changes, or use `npm run dev` for live reload. All backend settings live in `backend/.env` (see `backend/.env.example`); real environment variables override it. `DEV_MODE=true` turns on **Demo mode**: you can post events without a Bluesky account. Set `JETSTREAM_ENABLED=true` to index real records from the network.

## Logging in (Bluesky OAuth)

The login dialog has two tabs. **Bluesky** (the default) uses AT Protocol OAuth: the user types their handle, approves the app on their own Bluesky (PDS) sign-in page, and comes back logged in, so they never type a password into our site. **App password** is the second tab: the handle plus an app password created in Bluesky's settings.

Every login method implements one interface, `LoginMethod` (`frontend/src/login/loginMethod.js`):

| Class | What it does |
|---|---|
| `LoginMethod` | Abstract base: the contract (`id`, `form`, `loggedIn`/`did`/`handle`, `login`, `logout`, `restore`, and the `postXrpc`/`getXrpc` transport) (login methods know nothing about the app's records: `recordWriterFor(method)` in `frontend/src/records/accountWriter.js` adds the record operations, such as create an event or subscribe, on top of any method's transport) |
| `OAuthLogin` | "Log in with Bluesky"; runs the OAuth protocol through `OAuthClientAdapter` (`frontend/src/login/oauthClientAdapter.js`), a thin wrapper of `@atproto/oauth-client-browser` |
| `AppPasswordLogin` | Handle + app password (`frontend/src/login/appPasswordLogin.js`): finds the account's PDS (`accountServerDiscovery.js`), then runs the session with `@atproto/lex-password-session` |
| `LoginMethods` | The list of available methods (`frontend/src/login/loginMethods.js`): which one is in use, restoring sessions at startup |

Both methods are offered everywhere: on the live site, in `?mock` preview mode (where "Log in with Bluesky" uses an in-browser stand-in, `frontend/src/stubs/mockOAuth.js`, and both methods log in to the same fake account server), and on the `frontend/auth/demo/login.html` page (a bare page that drives the same `LoginMethods`; open it on the Vite dev server at `http://127.0.0.1:<port>`). The rest of the app only talks to the interface, and the login dialog builds one tab per method from its `form` description. **To add a login method:** write a class that `extends LoginMethod`, add it to `createLoginMethods()` in `frontend/src/login/loginMethodsFactory.js`, and add it to `IMPLEMENTATIONS` in `frontend/tests/loginMethod.test.js` so the shared contract tests check it.

The app asks only for the scopes it needs: `atproto` plus writing its own four record types (`app.communitymap.event`, `.group`, `.listener`, `.subscription`). They are defined once, in `shared/oauth-client-metadata.json`, which both the frontend and the backend read.

**Local development.** Open the site at **`http://127.0.0.1:<port>`**, not `localhost`: the OAuth spec only lets a PDS redirect back to the IP address, and the login cannot finish on a different origin (the app says so if you try). Locally the app uses a "loopback" client id that carries its scope and redirect URI itself, so nothing needs hosting.

**Production.**
1. Serve the site over https and set `PRODUCTION_SITE_URL` (in `backend/.env` or the host's environment) to its exact public address, e.g. `https://events.example.edu`.
2. The backend then publishes the client metadata at `https://events.example.edu/oauth-client-metadata.json`, built from the template above. That URL is the app's OAuth client id, and its redirect URI is the site root (`https://events.example.edu/`). Check it loads before testing a login.
3. Nothing else needs registering: a PDS downloads the metadata document the first time someone logs in.

Expired sessions: the OAuth library and `@atproto/lex-password-session` refresh access tokens on their own. When a session cannot be refreshed any more (revoked or too old), the app logs out and says "Your Bluesky session expired. Please log in again." Denying consent on the sign-in page returns to the site with "Login cancelled."

**Where login data is kept.** No login token is ever written to `localStorage`, which lasts forever and which any script on the page can read.

| Login | Kept in | What |
|---|---|---|
| Bluesky (OAuth) | IndexedDB (the OAuth library's) | tokens bound (DPoP) to a private key the browser can use but never export, so a copied token is useless elsewhere |
| Bluesky (OAuth) | `localStorage` `@@atproto/oauth-client-browser(sub)` | only which account is logged in (its public DID) |
| App password | `sessionStorage` `cm:atproto-session` | the session's tokens; gone when the tab closes |
| `?mock` Bluesky stand-in | `sessionStorage` `cm:mock-oauth-session` | fake tokens for the in-browser fake PDS |

The service worker never caches a request that carries an `Authorization` header (`frontend/sw.js`). `sessionStorage` and IndexedDB are not secret from scripts on the page either: what keeps injected scripts out is serving no untrusted script. App-password tokens are plain bearer tokens, so prefer "Log in with Bluesky". Tests: `frontend/tests/appSubscriptions.test.js`, `frontend/tests/mockOAuth.test.js`, `frontend/tests/sw.test.js`, and `e2e/tests/oauth-login.spec.js` (checks a real OAuth login's storage and that its key is non-extractable).

**Which scripts may run (Content-Security-Policy and integrity).** The built page carries a Content-Security-Policy that the build writes into `index.html` (`frontend/build/contentSecurityPolicyBuild.js`), from the same `.env` values the app uses:

| Allowed | From |
|---|---|
| Scripts | this site, and the exact Leaflet file (`VITE_LEAFLET_JS_URL`); no inline scripts, no `eval` |
| Styles | this site, the exact Leaflet stylesheet, and the inlined app stylesheet by its hash |
| Images | this site, `data:` (Leaflet's empty tile), Leaflet's `images/` folder, the tile server, and any `https:` address: the logged-in user's avatar is served by their own account server |
| Connections | this site and any `https:` address: Bluesky login talks to the user's own account server, which can be anywhere |
| Nothing | plugins (`object-src 'none'`); `<base>` and forms stay on this site |

The backend adds `Content-Security-Policy: frame-ancestors 'none'` (no other site may frame the app) and `X-Content-Type-Options: nosniff` to every response (`backend/utils/security_headers.py`). Leaflet is loaded from the CDN with Subresource Integrity: `VITE_LEAFLET_JS_INTEGRITY` and `VITE_LEAFLET_CSS_INTEGRITY` hold the files' SHA-384 hashes, and the browser refuses a copy with other contents. **Changing the Leaflet version means changing its URLs and both hashes together** (`openssl dgst -sha384 -binary leaflet.js | openssl base64 -A`); the app refuses to start without valid hashes. A new third-party script, stylesheet, image host or tile server must be added to the policy too, or the browser will block it (the security stories in `e2e/tests/security.spec.js` fail if any page action is blocked).

Backend layout: `api/` (HTTP endpoints), `store/` (database), `ingest/` (Jetstream, iCal, handles), `notify/` (subscriber notifications), `identity/` (DID documents, service auth), `jobs/` (background loops: expiry, iCal polling), `utils/` (helpers), `lexicon/` (record validators); `main.py`, `config.py`, `models.py` (data models), `atproto_ids.py` (record type names, DIDs, AT URIs) and `seed.py` sit in `backend/` itself.

Tests: `cd backend && ../.venv/bin/pytest` · `cd frontend && npm ci && npm test` (CI also runs `ruff check`, `ruff format --check`, `pyright -p ..`, `npm run lint` and `npm run format-check`)

Bundle-size budget: after `npm run build`, CI runs `npm run check-bundle-budget` in `frontend/`, which fails when the first download grows past its gzip budget: the main chunk (`dist/assets/index-*.js`, 35,000 bytes) or the service worker (`dist/sw.js`, 6,500 bytes). First lazy-load what the first paint does not need. If the first download really has to grow, raise the constant in `frontend/build/bundleBudget.js` in its own commit that says why, and update its test.

User-story tests (Playwright). `serve.sh` builds the frontend and starts its own seeded backend on :8100 (`backend/seed.py`); the stories that log in answer the AT Protocol servers (handle resolvers, PLC directory, PDS, OAuth server) with route-intercepted fakes (`e2e/tests/mockPasswordPds.js`, `e2e/tests/mockOAuthServer.js`), so tests never touch a real Bluesky account:
```bash
cp backend/.env.example backend/.env    # once
cp frontend/.env.example frontend/.env  # once
cd e2e && npm ci && npm run install-browsers
npm run test:e2e      # every story, desktop + mobile
npm run test:smoke    # just the smoke test
npm run report        # open the HTML report (traces, screenshots) after a failure
```

In CI the same tests run on every pull request; when one fails, CI goes red and the HTML report and `e2e/test-results` (traces and screenshots) are uploaded as the `playwright-report` artifact. To check that this still works, run the CI workflow by hand (Actions → CI → Run workflow) with **Force the smoke test to fail** ticked: it sets `E2E_FORCE_SMOKE_FAILURE=1`, the smoke test fails on purpose, and the run turns red with the trace attached. Locally: `E2E_FORCE_SMOKE_FAILURE=1 npm run test:smoke`. To test poor WiFi, call `throttle(page)` from `e2e/tests/network.js` (Chrome DevTools' Slow 3G numbers) before `page.goto`.

| User story | Spec |
|---|---|
| Smoke: the app shell renders and the feed loads, also on slow 3G (desktop + mobile) | `e2e/tests/smoke.spec.js` |
| Student discovers and filters events (desktop + mobile) | `e2e/tests/discover.spec.js` |
| Last-minute Larry: moves location, attendees notified live; edits time and place (details, feed, map); only the host sees Edit/Delete; deletes after an in-page confirmation, or cancels | `e2e/tests/last-minute-larry.spec.js` |
| Host Henry: Bluesky hashtag post syncs to the event | `e2e/tests/host-henry.spec.js` |
| Event indexing create/update/delete lifecycle (simulated PDS commits) | `e2e/tests/indexer.spec.js` |
| Tourist Timmy gets directions (Google Maps, Apple Maps, OpenStreetMap, copy coordinates), also from a map pin; a student adds an event to their calendar (.ics or Google Calendar), never for an expired event | `e2e/tests/directions-and-calendar.spec.js` |
| Events expire gracefully | `e2e/tests/expiry.spec.js` |
| Poor WiFi / offline (#30): the app shell, the feed, an event viewed earlier and map tiles still show offline with the offline banner; Create event and Subscribe explain they need a connection; back online, the banner goes and fresh events load; the app is installable; the date filter works from the cached list | `e2e/tests/offline.spec.js` |
| Log in with Bluesky (OAuth): approve, deny, tabs, silent token refresh | `e2e/tests/oauth-login.spec.js` (fake authorization server: `e2e/tests/mockOAuthServer.js`) |
| Log in with a Bluesky app password: handle and avatar in the header, password never stored, "Dev login" notice, settings link, wrong password, unknown handle, server down, stays logged in after a reload, log out, then Create event and Subscribe ask to log in | `e2e/tests/app-password-login.spec.js` (fake account servers: `e2e/tests/mockPasswordPds.js`) |
| Publish an event and subscribe to it before it is indexed | `e2e/tests/publish-and-subscribe.spec.js` |
| Small phones (280px and 320px wide): every button fits, nothing scrolls sideways | `e2e/tests/mobile-layout.spec.js` |
| Security: the page breaks no rule of its policy (feed, map, forms, demo, Bluesky login); a tampered map library is refused | `e2e/tests/security.spec.js` |

## Load times

How long until the feed is usable (the first event card is on screen), PRD 3.1.2. Each profile is the median of 5 visits; *stable* and *slow 3G* are first visits with nothing cached, *offline* is a repeat visit with no network, answered by the service worker.

| Profile | Feed usable (median) | Fastest – slowest | DOMContentLoaded (median) |
|---|---|---|---|
| Stable | 74 ms | 67 – 173 ms | 36 ms |
| Slow 3G | 8170 ms | 8136 – 8203 ms | 5974 ms |
| Offline (repeat visit) | 62 ms | 55 – 66 ms | 15 ms |

Measured 2026-12-06 on an Apple M1 (macOS 26.6), Chromium from Playwright 1.65, against the e2e server (`e2e/serve.sh`: the production build and a seeded backend on 127.0.0.1). *Stable* is therefore the app's own cost with no network delay; *slow 3G* uses Chrome DevTools' Slow 3G numbers (2 s round trip, 400 kbit/s, `e2e/tests/network.js`), where most of the time is round trips. To measure again: `cd e2e && npm run measure:load-time` (prints this table; also attached to the HTML report as `load-times.json`).

## What it does

| Requirement (from the spec) | Where |
|---|---|
| Curated feed: list view first, filters by tag, group and text, "near me" | `frontend/src/views/list/listView.js`, `filterBar.js`, `GET /api/events` |
| Map of events/POIs (secondary tab, loaded on demand) | `frontend/src/views/map/mapView.js` (Leaflet + OSM; tile URL is configurable) |
| Hosts post events with a time window and location | `recordWriterFor` (`frontend/src/records/accountWriter.js`) writes `app.communitymap.event` to the user's PDS through their login method |
| Events expire gracefully | Badges show "Ending soon", subscribers get an "ended" notice, then `backend/jobs/expiry.py` removes the event |
| Subscribe to an event and get notified when it changes | A subscription is an `app.communitymap.subscription` record in the subscriber's own account (`frontend/src/subscriptions/subscriptionStore.js`); the backend learns it from Jetstream (`backend/ingest/processor.py`) and notifies that account by its DID (`backend/notify/`, `/api/notifications?subscriberId=<DID>`, SSE stream, plus catch-up on reconnect) |
| Only you can read your notifications | Every notification request carries an AT Protocol service auth token from the user's own PDS (`frontend/src/serviceAuth.js`); the backend checks its signature against the account's DID document (`backend/identity/`). The live stream opens with a one-time ticket, because `EventSource` cannot send headers |
| Listeners: sync event updates from Bluesky posts (Host Henry) | An `app.communitymap.listener` record. A post with `#hashtag` becomes an announcement on the event |
| Import from other sources | iCal feeds (`backend/ingest/ical.py`, `POST /api/import/ical`) |
| Poor campus WiFi, offline (#30) | An installable Progressive Web App (`frontend/public/manifest.webmanifest`), with the trident as its icon: PNGs at 192 and 512 px, a maskable 512 px copy with the trident inside Android's safe zone, and a 180 px Apple touch icon for iPhones (`frontend/tests/appIcons.test.js` checks each file's real size). The service worker (`frontend/sw.js`) caches the app shell, the API answers (feed pages, event details) and the map tiles viewed (capped, used only when the network fails). Offline, a banner says the events are saved copies, and posting, editing and subscribing explain that they need a connection (`frontend/src/connectionGuard.js`). Responses are gzipped. Load times: see below |
| No location stored | The user's position stays in the browser. The server never sees it |

## Docs

- [AT Protocol glossary](docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): start here if DID, PDS or "record" are new to you
- [Architecture + infrastructure diagram](docs/projects/triton-event-feed/ARCHITECTURE.md)
- [How the work was split](docs/projects/triton-event-feed/TEAM.md)
- [Design decisions to debate](docs/projects/triton-event-feed/DECISIONS.md)
- [AppView storage and Jetstream ingestion ADR](docs/projects/triton-event-feed/ADR/AppView-Storage-And-Ingestion.md)
- [API and record contracts](docs/projects/triton-event-feed/CONTRACTS.md) · [Lexicons](lexicons/)
