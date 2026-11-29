# Community Map

Campus events on the AT Protocol. Students browse a feed of events near UCSD, filter by tag or org, and subscribe to get live updates. Hosts post events with their Bluesky account, so the data lives in their own PDS and not in our database.

**Status:** working prototype. It has 98 backend tests, 81 frontend tests and 16 Playwright user-story tests, and CI runs all of them.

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
| `LoginMethod` | Abstract base: the contract (`id`, `form`, `loggedIn`/`did`/`handle`, `login`, `logout`, `restore`, and the `postXrpc`/`getXrpc` transport) (login methods know nothing about the app's records: `recordWriterFor(method)` in `frontend/src/repoRecords.js` adds the record operations, such as create an event or subscribe, on top of any method's transport) |
| `OAuthLogin` | "Log in with Bluesky"; runs the OAuth protocol through Charlie's `AuthProvider` (`frontend/auth/auth.js`) |
| `AppPasswordLogin` | Handle + app password |
| `LoginMethods` | The list of available methods (`frontend/src/login/loginMethods.js`): which one is in use, restoring sessions at startup |

Both methods are offered everywhere: on the live site, in `?mock` preview mode (where "Log in with Bluesky" uses an in-browser stand-in, `frontend/src/stubs/mockOAuth.js`, and both methods log in to the same fake account server), and on the `frontend/auth/demo/` page. The rest of the app only talks to the interface, and the login dialog builds one tab per method from its `form` description. **To add a login method:** write a class that `extends LoginMethod`, add it to `createLoginMethods()` in `frontend/src/login/loginMethodsFactory.js`, and add it to `IMPLEMENTATIONS` in `frontend/tests/loginMethod.test.js` so the shared contract tests check it.

The app asks only for the scopes it needs: `atproto` plus writing its own three record types (`app.communitymap.event`, `.listener`, `.subscription`). They are defined once, in `shared/oauth-client-metadata.json`, which both the frontend and the backend read.

**Local development.** Open the site at **`http://127.0.0.1:<port>`**, not `localhost`: the OAuth spec only lets a PDS redirect back to the IP address, and the login cannot finish on a different origin (the app says so if you try). Locally the app uses a "loopback" client id that carries its scope and redirect URI itself, so nothing needs hosting.

**Production.**
1. Serve the site over https and set `PRODUCTION_SITE_URL` (in `backend/.env` or the host's environment) to its exact public address, e.g. `https://events.example.edu`.
2. The backend then publishes the client metadata at `https://events.example.edu/oauth-client-metadata.json`, built from the template above. That URL is the app's OAuth client id, and its redirect URI is the site root (`https://events.example.edu/`). Check it loads before testing a login.
3. Nothing else needs registering: a PDS downloads the metadata document the first time someone logs in.

Expired sessions: the OAuth library refreshes access tokens on its own. When a session cannot be refreshed any more (revoked or too old), the app logs out and says "Your Bluesky session expired. Please log in again." Denying consent on the sign-in page returns to the site with "Login cancelled."

Backend layout: `api/` (HTTP endpoints), `store/` (database), `ingest/` (Jetstream, iCal, handles), `notify/` (subscriber notifications), `utils/` (helpers), `lexicon/` (record validators); `main.py`, `config.py`, `models.py`, `expiry.py` and `seed.py` sit in `backend/` itself.

Tests: `cd backend && ../.venv/bin/pytest` · `cd frontend && npm ci && npm test`

User-story tests (Playwright; `serve.sh` builds the frontend and starts its own seeded backend on :8100, so tests never touch a real Bluesky account):
```bash
cp backend/.env.example backend/.env    # once
cp frontend/.env.example frontend/.env  # once
cd e2e && npm ci && npm run install-browsers
npm run test:e2e      # every story, desktop + mobile
npm run test:smoke    # just the smoke test
npm run report        # open the HTML report (traces, screenshots) after a failure
```

In CI the same tests run on every pull request; when one fails, the HTML report and `e2e/test-results` (traces and screenshots) are uploaded as the `playwright-report` artifact. To test poor WiFi, call `throttle(page)` from `e2e/tests/network.js` (Chrome DevTools' Slow 3G numbers) before `page.goto`.

| User story | Spec |
|---|---|
| Smoke: the app shell renders and the feed loads, also on slow 3G (desktop + mobile) | `e2e/tests/smoke.spec.js` |
| Student discovers and filters events (desktop + mobile) | `e2e/tests/discover.spec.js` |
| Last-minute Larry: moves location, attendees notified live | `e2e/tests/last-minute-larry.spec.js` |
| Host Henry: Bluesky hashtag post syncs to the event | `e2e/tests/host-henry.spec.js` |
| Events expire gracefully | `e2e/tests/expiry.spec.js` |
| Poor WiFi: cached feed while offline | `e2e/tests/offline.spec.js` |
| Log in with Bluesky (OAuth): approve, deny, tabs, silent token refresh | `e2e/tests/oauth-login.spec.js` (fake authorization server: `e2e/tests/mockOAuthServer.js`) |
| Publish an event and subscribe to it before it is indexed | `e2e/tests/publish-and-subscribe.spec.js` |
| Small phones (280px and 320px wide): every button fits, nothing scrolls sideways | `e2e/tests/mobile-layout.spec.js` |

## What it does

| Requirement (from the spec) | Where |
|---|---|
| Curated feed: list view first, filters by tag, group and text, "near me" | `frontend/src/views/listView.js`, `filterBar.js`, `GET /api/events` |
| Map of events/POIs (secondary tab, loaded on demand) | `frontend/src/views/mapView.js` (Leaflet + OSM; tile URL is configurable) |
| Hosts post events with a time window and location | `frontend/src/atproto.js` writes `app.communitymap.event` to the user's PDS |
| Events expire gracefully | Badges show "Ending soon", subscribers get an "ended" notice, then `backend/expiry.py` removes the event |
| Subscribe to an event and get notified when it changes | A subscription is an `app.communitymap.subscription` record in the subscriber's own account (`frontend/src/subscriptions.js`); the backend learns it from Jetstream (`backend/ingest/processor.py`) and notifies that account by its DID (`backend/notify/`, `/api/notifications?subscriberId=<DID>`, SSE stream, plus catch-up on reconnect) |
| Only you can read your notifications | Every notification request carries an AT Protocol service auth token from the user's own PDS (`frontend/src/serviceAuth.js`); the backend checks its signature against the account's DID document (`backend/identity/`). The live stream opens with a one-time ticket, because `EventSource` cannot send headers |
| Listeners: sync event updates from Bluesky posts (Host Henry) | An `app.communitymap.listener` record. A post with `#hashtag` becomes an announcement on the event |
| Import from other sources | iCal feeds (`backend/ingest/ical.py`, `POST /api/import/ical`) |
| Poor campus WiFi | A service worker caches the app shell and API responses, the app shows a stale-data banner, and responses are gzipped |
| No location stored | The user's position stays in the browser. The server never sees it |

## Docs

- [AT Protocol glossary](docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): start here if DID, PDS or "record" are new to you
- [Architecture + infrastructure diagram](docs/projects/triton-event-feed/ARCHITECTURE.md)
- [How the work was split](docs/projects/triton-event-feed/TEAM.md)
- [Design decisions to debate](docs/projects/triton-event-feed/DECISIONS.md)
- [API and record contracts](docs/projects/triton-event-feed/CONTRACTS.md) · [Lexicons](lexicons/)
