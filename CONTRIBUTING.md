# Contributing to Triton Event Feed

This is the developer handoff for Triton Event Feed: how the system is built, how the
code is laid out, the quirks to know before changing it, the standards every change
must meet, and how to get a development environment running. For what the app does
from a user's point of view, see [README.md](README.md).

## Table of contents

- [1. Project at a glance](#1-project-at-a-glance)
- [2. Getting started developing](#2-getting-started-developing)
  - [2.1 Prerequisites](#21-prerequisites)
  - [2.2 Clone the repositories](#22-clone-the-repositories)
  - [2.3 Install dependencies](#23-install-dependencies)
  - [2.4 Configure the environment](#24-configure-the-environment)
  - [2.5 Run the app](#25-run-the-app)
  - [2.6 Run the tests and checks](#26-run-the-tests-and-checks)
- [3. Architecture](#3-architecture)
  - [3.1 The big idea: a read-only AppView](#31-the-big-idea-a-read-only-appview)
  - [3.2 System diagram](#32-system-diagram)
  - [3.3 How data moves](#33-how-data-moves)
  - [3.4 Backend architecture](#34-backend-architecture)
  - [3.5 Frontend architecture](#35-frontend-architecture)
  - [3.6 Login and security](#36-login-and-security)
  - [3.7 Offline support and performance](#37-offline-support-and-performance)
- [4. Codebase tour](#4-codebase-tour)
- [5. Design quirks and gotchas](#5-design-quirks-and-gotchas)
- [6. Coding standards](#6-coding-standards)
  - [6.1 Rules for every change](#61-rules-for-every-change)
  - [6.2 JavaScript](#62-javascript)
  - [6.3 Python](#63-python)
  - [6.4 Dependencies](#64-dependencies)
  - [6.5 What enforces what](#65-what-enforces-what)
- [7. Testing](#7-testing)
  - [7.1 Unit tests](#71-unit-tests)
  - [7.2 End-to-end user stories (Playwright)](#72-end-to-end-user-stories-playwright)
  - [7.3 Measuring load times](#73-measuring-load-times)
- [8. Workflow: issues, branches and pull requests](#8-workflow-issues-branches-and-pull-requests)
- [9. Deployment](#9-deployment)
  - [9.1 How production runs](#91-how-production-runs)
  - [9.2 Setting up a new machine](#92-setting-up-a-new-machine)
  - [9.3 Looking after the machine](#93-looking-after-the-machine)
  - [9.4 Moving to a custom domain](#94-moving-to-a-custom-domain)
- [10. Configuration reference](#10-configuration-reference)
- [11. Further reading](#11-further-reading)

## 1. Project at a glance

Triton Event Feed is a campus event feed for UC San Diego built on the
[AT Protocol](https://atproto.com) (the network behind Bluesky). Hosts post events
with their Bluesky account, so each event is a record in the host's own account
server (PDS), not in our database. Our backend indexes those records from the
network and serves a fast, filterable feed, a map, and live notifications.

| | |
|---|---|
| **Live site** | <https://triton-event-feed.fly.dev> (deployed from `main`) |
| **Frontend** | Vanilla JavaScript (ES modules, no framework), built with Vite. An installable Progressive Web App with a hand-written service worker. Leaflet for the map |
| **Backend** | Python 3.12, FastAPI, SQLite. Reads the network through Jetstream; pushes notifications over Server-Sent Events (SSE) |
| **Protocol** | AT Protocol records under `app.communitymap.*` (schemas in [`lexicons/`](lexicons/)); login with AT Protocol OAuth or a Bluesky app password |
| **Tests** | Vitest (frontend), pytest (backend), Playwright user stories (desktop and phone) |
| **CI/CD** | GitHub Actions: [`ci.yml`](.github/workflows/ci.yml) on every pull request; [`fly-deploy.yml`](.github/workflows/fly-deploy.yml) deploys `main` to Fly.io |
| **Product requirements** | [PRD.md](PRD.md) |

## 2. Getting started developing

### 2.1 Prerequisites

| Tool | Version | Why |
|---|---|---|
| Git | any recent | |
| Python | 3.12 | the backend (`requires-python = ">=3.12"`) |
| [uv](https://docs.astral.sh/uv/) | recommended | installs the backend's exact, locked dependencies (`backend/uv.lock`); plain `pip` works too |
| Node.js | 22 (from [`.nvmrc`](.nvmrc); `nvm use`) | the frontend build and tests, and the Playwright stories |
| `openssl` | any | only to update the map library's integrity hashes |

### 2.2 Clone the repositories

```bash
git clone https://github.com/CSE-210-F26-02/triton-event-feed.git
```

The design notes (architecture, AT Protocol glossary, ADRs, API contracts) live in a
**separate repository, Documentation-Notes**. `docs/` in this repo is a symbolic link
to `../Documentation-Notes/docs`, so clone that repository next to this one to make
the link work. Edit the notes there, not through this repo. Links into `docs/` are
broken on GitHub and in a clone without the sibling repository.

### 2.3 Install dependencies

```bash
# Backend: creates backend/.venv with the locked versions (runtime + dev tools)
cd backend
uv sync
# or, without uv:
#   python3.12 -m venv .venv && .venv/bin/pip install --require-hashes -r requirements-dev.lock

# Frontend
cd ../frontend
npm ci

# End-to-end stories (only needed to run Playwright)
cd ../e2e
npm ci
npm run install-browsers     # Playwright's Chromium
```

### 2.4 Configure the environment

Both halves read a `.env` file, and both refuse to start with a missing or invalid
value and say which one.

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Every variable is explained in its `.env.example`; [section 10](#10-configuration-reference)
summarises the ones you are most likely to change. Two rules:

- **Never put a secret in `frontend/.env`.** Vite copies every `VITE_*` value into
  the JavaScript it serves, so anyone can read it. Secrets belong in `backend/.env`.
- Real environment variables override `backend/.env` (that is how production and
  the e2e server configure the backend).

### 2.5 Run the app

Pick whichever setup fits the change.

**A. The full stack, as in production** (the backend serves the built frontend):

```bash
cd frontend && npm run build          # -> frontend/dist; rebuild after frontend changes
cd ../backend
.venv/bin/python seed.py              # 12 sample UCSD events
DEV_MODE=true .venv/bin/uvicorn main:create_app --factory --reload
# open http://127.0.0.1:8000          API docs: http://127.0.0.1:8000/docs
```

`DEV_MODE=true` turns on demo mode: a "Dev login" lets you post events without a
Bluesky account (they go to the local index only, through `POST /api/dev/records`).
Set `JETSTREAM_ENABLED=true` to index real records from the network.

**B. Frontend only, with no backend at all (`?mock` mode):**

```bash
cd frontend && npm run dev
# open http://127.0.0.1:5173/?mock
```

`?mock` answers `/api/*` from in-browser sample data and the AT Protocol calls from a
fake account server, so every screen works, including both logins, posting and
subscriptions (see [section 5](#5-design-quirks-and-gotchas)). This is the fastest way
to work on the UI. Vite reloads on every save.

**C. The Vite dev server against a running backend:** start the backend as in A, set
`VITE_API_BASE_URL=http://127.0.0.1:8000` in `frontend/.env`, then `npm run dev`.
Leave `DEV_CORS_ORIGINS=*` in `backend/.env` so the dev server may call the API.
Restart `npm run dev` after editing `.env`.

> **Use `http://127.0.0.1`, not `localhost`.** "Log in with Bluesky" (OAuth) only
> redirects back to the IP address, so a login started on `localhost` cannot finish.
> The app warns you if you try.

### 2.6 Run the tests and checks

CI runs all of these on every pull request, and a change is not done until they all
pass. Run them before you push:

| Where | Command | What it checks |
|---|---|---|
| `backend/` | `.venv/bin/ruff check .` | lint |
| `backend/` | `.venv/bin/ruff format --check .` | formatting |
| `backend/` | `.venv/bin/pyright -p ..` | types (same settings as VS Code's Pylance) |
| `backend/` | `.venv/bin/pytest -q --cov` | unit tests, docstring, naming and function-length rules, coverage floor (95%) |
| `frontend/` | `npm run lint` | ESLint, including JSDoc, naming and function-size rules |
| `frontend/` | `npm run format-check` | Prettier |
| `frontend/` | `npm run test:coverage` | Vitest unit tests and coverage floors |
| `frontend/` | `npm run build && npm run check-bundle-budget` | the build, and the first download's size budget |
| `e2e/` | `npm run lint && npm run format-check` | the stories follow the same lint and formatting rules |
| `e2e/` | `npm test` | every Playwright user story, desktop and phone |

`npm run format` (frontend, e2e) and `ruff format .` (backend) fix formatting for you.

## 3. Architecture

### 3.1 The big idea: a read-only AppView

New to the AT Protocol? A few terms first (the full glossary is in the docs repository):

| Term | Meaning here |
|---|---|
| **PDS** (Personal Data Server) | The server that holds a user's account and data, for example `bsky.social` |
| **DID** | A user's permanent account id, such as `did:plc:…`. Handles (`alice.bsky.social`) can change; DIDs cannot |
| **Record** | A JSON document in a user's PDS, typed by a lexicon (schema). Every record is public |
| **Lexicon / NSID** | A record schema and its name, such as `app.communitymap.event` |
| **Jetstream** | A public stream of every record change on the network, as JSON over a WebSocket |
| **AppView** | A server that reads records from the network and serves an app-specific view of them. Our backend is one |

The design follows from one decision: **the browser writes, and the backend only
reads.** A host's browser writes the event record straight to the host's own PDS.
Our backend never holds users' credentials and never writes user data. It learns
about records from Jetstream, validates them, keeps an index in SQLite, and serves
that index to the app. Users own their data, and the index can be rebuilt by
replaying the network.

The app uses four record types, defined once in [`lexicons/app/communitymap/`](lexicons/app/communitymap/):

| Record | Written by | Purpose |
|---|---|---|
| `app.communitymap.event` | a host | an event: name, times, place, position, tags, group |
| `app.communitymap.group` | a host | a club or organization that events can belong to |
| `app.communitymap.listener` | a host | "turn my Bluesky posts with this hashtag into updates on this event" |
| `app.communitymap.subscription` | any user | "notify me when this event changes" |

### 3.2 System diagram

```mermaid
flowchart LR
  subgraph Browser["Browser (vanilla JS PWA)"]
    UI["List / map / detail / compose views"]
    SW["Service worker<br/>offline cache"]
    GEO["Geolocation<br/>(never leaves the device)"]
  end

  subgraph ATP["AT Protocol network"]
    PDS[("User's PDS")]
    JS["Jetstream"]
    PLC["plc.directory<br/>DID documents"]
  end

  subgraph Host["Our container (Fly.io, one machine)"]
    API["FastAPI AppView<br/>/api/* + the built frontend"]
    ING["Ingest<br/>Jetstream client, commit processor"]
    JOBS["Jobs<br/>expiry sweeper, iCal poller"]
    NOTIF["Notifier<br/>SSE fan-out"]
    DB[("SQLite index")]
  end

  PHOTON["Photon place search<br/>(OpenStreetMap)"]
  ICS["External calendars (.ics)"]

  UI -- "OAuth login, create/edit/delete records" --> PDS
  PDS --> JS -- "event, group, listener, subscription records<br/>and posts from listener accounts" --> ING
  ING --> DB
  ING -. DID lookups .-> PLC
  JOBS --> DB
  JOBS -- "HTTP poll" --> ICS
  ING & JOBS --> NOTIF --> DB
  UI -- "GET /api/events, /groups, /tags, /places" --> API --> DB
  API --> PHOTON
  NOTIF -- "SSE stream" --> UI
  SW -. caches .- API
```

### 3.3 How data moves

1. **Write.** The host's browser creates an `app.communitymap.event` record in the
   host's PDS, through their login (`frontend/src/records/accountWriter.js`).
2. **Index.** The PDS publishes the change; Jetstream streams it to our
   `JetstreamClient`, and `CommitProcessor` (`backend/ingest/processor.py`) validates
   it against the lexicon and stores it in SQLite. The stream position (cursor) is
   saved, so a restart picks up where it left off. This round trip usually takes about
   a second, which is why a new event is not in the feed instantly.
3. **Read.** The app loads `GET /api/events` (filters, paging, date ranges), groups,
   tags and place suggestions from the backend.
4. **Subscribe.** A subscription is a record in the *subscriber's* PDS. The backend
   learns about it from Jetstream like any other record.
5. **Notify.** When an indexed event changes something people can see (time, place,
   name), the processor builds a readable diff and sends it to every subscriber. They
   receive it on the SSE stream; it is also saved, so they catch up after being away.
   Reading notifications requires proof of identity (see [3.6](#36-login-and-security)).
6. **Listeners (the "Host Henry" story).** When a host with a listener record posts
   on Bluesky with the listener's hashtag, the post becomes an announcement on the
   event. The backend follows only posts from accounts that have a listener, never
   the whole firehose.
7. **Expire.** A background job (`backend/jobs/expiry.py`) tells subscribers an event
   has ended, then removes it from the index. The record stays in the host's PDS: it
   is their data, not ours to delete.

### 3.4 Backend architecture

- **Composition root:** `backend/main.py` (`create_app`) is the only module that
  knows the concrete classes. It reads settings, builds the store, notifier, ingest
  and jobs, mounts the routers and the built frontend, and starts the background
  tasks.
- **Interfaces first:** each area depends on Python `Protocol`s, not
  implementations. `store/base.py` defines the store's roles (`EventIndex`,
  `GroupIndex`, `SubscriptionIndex`, `NotificationLog`, `CursorStore`,
  `CampusBuildingDirectory`, …); `notify/base.py` defines `Notifier`. Swapping SQLite
  for Postgres, for example, means one new store package plus a change in `main.py`.
- **HTTP layer:** `api/` holds one router per resource. `api/deps.py` is the only
  module that reads `app.state`; `api/views.py` shapes the JSON responses.
- **Settings:** `config.py` loads `backend/.env` plus the environment and validates
  everything at startup.
- **Safety:** every outbound fetch to a user-supplied URL (iCal feeds) goes through
  `utils/netguard.py`, which blocks private and internal addresses (SSRF).
  `utils/security_headers.py` adds headers to every response.

### 3.5 Frontend architecture

- **No framework.** `src/store.js` is a tiny observable store, "the app's entire
  framework": views subscribe to it and redraw from state. `src/appState.js` documents
  every state field and who writes it. `src/signal.js` connects modules that react to
  each other's actions.
- **Composition root:** `src/app.js` is the only module that knows every other one.
  It builds services (`appServices.js`), the login dialog and subscription services,
  the views, then the connections between them (`appConnections.js`), and runs the
  startup sequence (`appStartup.js`).
- **Routing:** hash-based (`src/router.js`), so every event has a shareable URL on any
  static host: `#/event/<host DID>/<record key>`, `#/group/<DID>/<record key>`,
  `#/subscriptions`.
- **Lazy loading:** anything the first screen does not need is loaded on first use:
  the login code, the login dialog, the compose form, the event detail pane, group
  pages, the map library and the lexicon validator. This keeps the first download
  inside its size budget (see [3.7](#37-offline-support-and-performance)).
- **Login methods:** every login implements one interface, `LoginMethod`
  (`src/login/loginMethod.js`). `OAuthLogin` runs AT Protocol OAuth through
  `@atproto/oauth-client-browser`; `AppPasswordLogin` uses a handle and app password
  through `@atproto/lex-password-session`; `LoginMethods` (`loginMethods.js`) tracks
  which one is in use. The login dialog builds one tab per method. Login methods know
  nothing about the app's records: `recordWriterFor(method)`
  (`src/records/accountWriter.js`) adds the record operations on top of any method's
  transport. **To add a login method:** write a class that `extends LoginMethod`, add
  it to `createLoginMethods()` in `src/login/loginMethodsFactory.js`, and add it to
  `IMPLEMENTATIONS` in `frontend/tests/loginMethod.test.js` so the shared contract
  tests run against it.
- **Build plugins** (`frontend/build/`, wired in `vite.config.mjs`): inline the
  stylesheet, write the Content-Security-Policy, add map resource hints, emit the
  service worker with its precache list, and check the bundle budget.

### 3.6 Login and security

**Where login data is kept.** No login token is ever written to `localStorage`.

| Login | Kept in | What |
|---|---|---|
| Bluesky (OAuth) | IndexedDB (the OAuth library's) | tokens bound (DPoP) to a private key the browser can use but never export, so a copied token is useless elsewhere |
| Bluesky (OAuth) | `localStorage` `@@atproto/oauth-client-browser(sub)` | only which account is logged in (its public DID) |
| App password | `sessionStorage` `cm:atproto-session` | the session's tokens; gone when the tab closes |
| `?mock` Bluesky stand-in | `sessionStorage` `cm:mock-oauth-session` | fake tokens for the in-browser fake PDS |

The service worker never caches a request that carries an `Authorization` header.
App-password tokens are plain bearer tokens, so prefer "Log in with Bluesky".

**OAuth scope and client metadata.** The app asks only for `atproto` plus writing its
four record types, and `rpc:app.communitymap.getNotifications` (see below). The scope
is defined once in [`shared/oauth-client-metadata.json`](shared/oauth-client-metadata.json),
which both halves read. Locally the app uses a "loopback" client id, so nothing needs
hosting. In production, `PRODUCTION_SITE_URL` must be the site's exact https address:
the backend publishes the client metadata at `<site>/oauth-client-metadata.json`, and
that URL is the app's OAuth client id. Nothing needs registering; a PDS downloads the
document the first time someone logs in. Expired sessions refresh on their own; when
that fails, the app logs out with "Your Bluesky session expired. Please log in again."

**Reading notifications.** Subscriptions are public records, but notifications are
private. Every notification request carries an AT Protocol service auth token issued
by the user's own PDS (`src/serviceAuth.js`); the backend checks its signature
against the account's DID document (`backend/identity/`). The SSE stream opens with a
one-time ticket, because `EventSource` cannot send headers.

**Content-Security-Policy.** The build writes the policy into `index.html`
(`frontend/build/contentSecurityPolicyBuild.js`) from the same `.env` values the app
uses:

| Allowed | From |
|---|---|
| Scripts | this site and the exact Leaflet file; no inline scripts, no `eval` |
| Styles | this site, the exact Leaflet stylesheet, and the inlined app stylesheet by its hash |
| Images | this site, `data:`, Leaflet's images, the tile server, and any `https:` address (avatars are served by each user's own PDS) |
| Connections | this site and any `https:` address (each user's PDS can be anywhere) |
| Nothing | plugins (`object-src 'none'`); `<base>` and forms stay on this site |

The backend adds `Content-Security-Policy: frame-ancestors 'none'` and
`X-Content-Type-Options: nosniff` to every response. Leaflet loads from a CDN with
Subresource Integrity (`VITE_LEAFLET_JS_INTEGRITY`, `VITE_LEAFLET_CSS_INTEGRITY`).

### 3.7 Offline support and performance

**Service worker** (`frontend/sw.js`, a hand-written classic script). The build
(`frontend/build/serviceWorkerBuild.js`) fills in its constants: a per-build
`VERSION`, the `SHELL` list of files to precache, and the map caching settings.

| What | Strategy |
|---|---|
| App shell (page, scripts, styles, icons) | precached at install; each deploy gets fresh caches and deletes the old ones |
| API answers (feed pages, event details) | network first; the saved copy is used offline and marked stale, so the list says it is a saved copy |
| Map tiles | network first (so the tile provider's HTTP caching rules apply); the saved copy is used only when the network fails; at most 300 tiles; never stores `no-store` or opaque responses; kept across deploys |
| Leaflet library | cache first |
| Requests with `Authorization` | never cached |

While offline (`src/connectivity.js`), the app shows a banner, dims write buttons
(`[data-requires-connection]`), and `src/connectionGuard.js` explains instead of
acting. Back online, the feed and any open event reload.

**Bundle-size budget.** After `npm run build`, `npm run check-bundle-budget` fails
when the first download grows past its gzip budget: the main chunk
(`dist/assets/index-*.js`, **35,000 bytes**) or the service worker (`dist/sw.js`,
**6,500 bytes**). The main chunk is close to its limit, so lazy-load anything the first
paint does not need. If the first download really must grow, raise the constant in
`frontend/build/bundleBudget.js` in its own commit that says why, and update its test.

**Measured load times** (time until the first event card is on screen; median of 5
visits; Apple M1, Playwright's Chromium, against the e2e server):

| Profile | Feed usable (median) | Fastest – slowest | DOMContentLoaded (median) |
|---|---|---|---|
| Stable (first visit) | 74 ms | 67 – 173 ms | 36 ms |
| Slow 3G (first visit) | 8170 ms | 8136 – 8203 ms | 5974 ms |
| Offline (repeat visit) | 62 ms | 55 – 66 ms | 15 ms |

Measured 2026-12-06. *Stable* is the app's own cost with no network delay; *slow 3G*
uses Chrome DevTools' Slow 3G numbers (2 s round trip, 400 kbit/s), where most of the
time is round trips. To measure again, see [7.3](#73-measuring-load-times).

## 4. Codebase tour

```
.
├── PRD.md                      product requirements
├── lexicons/app/communitymap/  record schemas: the public contract on the network
├── shared/                     files both halves read (OAuth client metadata, naming denylist)
├── fixtures/                   shared test data both halves check against (e.g. event-query/contract.json)
├── backend/
│   ├── main.py                 composition root: create_app(), background tasks
│   ├── config.py               settings from .env + environment, validated at startup
│   ├── models.py               Pydantic models shared by every area
│   ├── atproto_ids.py          NSIDs, DID checks, AT URI build/parse
│   ├── seed.py                 sample UCSD events for local runs and e2e
│   ├── api/                    HTTP routers: events, groups, subscriptions, places, addresses,
│   │                           imports, oauth, service_identity, meta (health), dev (demo mode)
│   ├── store/                  base.py (Protocols) and sqlite/ (the implementation, schema, migrations)
│   ├── ingest/                 Jetstream client, commit processor, diffs, hashtags, iCal, handles
│   ├── notify/                 Notifier Protocol and the SSE service
│   ├── identity/               DID documents, service auth checks, stream tickets
│   ├── jobs/                   expiry sweeper, iCal poller
│   ├── places/                 place and address search (Photon), campus building lists, "WLH 2005" parsing
│   ├── domain/                 event lifecycle rules
│   ├── lexicon/                record validators (read lexicons/)
│   ├── utils/                  netguard (SSRF), clock, HTTP caching, security headers, static files
│   └── tests/                  pytest, including the style guards (naming, docstrings, function length)
├── frontend/
│   ├── index.html, styles.css  the page and its stylesheet
│   ├── sw.js                   the service worker (classic script; the build fills in its constants)
│   ├── public/                 files served as-is: manifest.webmanifest, app icons
│   ├── assets/                 images bundled by Vite
│   ├── build/                  Vite plugins: CSP, inline stylesheet, map hints, service worker, bundle budget
│   ├── auth/demo/              a bare login demo page (open it on the dev server)
│   ├── src/
│   │   ├── main.js, app.js     entry point and composition root (+ appServices, appState,
│   │   │                       appConnections, appRenderer, appStartup)
│   │   ├── store.js, signal.js, router.js, api.js, cache.js, config.js
│   │   ├── events/             what to list: queries, dates, status, distance, calendar export, directions
│   │   ├── records/            building and writing records; writers for accounts and demo mode
│   │   ├── login/              LoginMethod and its implementations
│   │   ├── subscriptions/      subscription records, notification client, live stream
│   │   ├── lexicon/            record schemas and validation in the browser
│   │   ├── xrpc/               requests to a PDS
│   │   ├── stubs/              ?mock mode fakes: mock API, PDS, OAuth, indexer
│   │   └── views/              list/, map/, detail/, compose/, group/, plus header, filters, dialogs
│   └── tests/                  Vitest unit tests (jsdom)
├── e2e/
│   ├── serve.sh                builds the frontend and starts a seeded backend on :8100
│   ├── playwright.config.js    desktop and phone projects
│   └── tests/                  one *.spec.js per user story, plus fakes (mock PDS, OAuth server)
├── docs -> ../Documentation-Notes/docs   design notes (separate repository)
├── Dockerfile, fly.toml        production image and Fly.io settings
└── .github/workflows/          ci.yml (checks) and fly-deploy.yml (deploy)
```

## 5. Design quirks and gotchas

Read these before your first change; each one has caught someone out.

1. **New events are not instant.** Writes go browser → PDS → Jetstream → our index,
   usually about a second. Never "fix" this by writing to our database from the
   frontend. Locally, demo mode's `POST /api/dev/records` stands in for Jetstream.
2. **Run exactly one backend instance.** The SQLite index lives on one volume and the
   Jetstream connection runs inside the process. Two machines would index twice and
   split the data. After any deploy that changes machines, check `fly scale count 1`.
3. **The backend serves `frontend/dist`, not the source.** After a frontend change,
   rebuild (`npm run build`) or use `npm run dev`. The backend refuses to serve the
   `frontend/` source folder itself.
4. **Open the app on `127.0.0.1`, never `localhost`**, or OAuth logins cannot finish.
5. **`?mock` mode must stay in step with the real backend and PDS.** The logged-in
   Playwright stories depend on it. The `/api/events` filters are pinned to the
   backend's by `fixtures/event-query/contract.json`; if you change a filter on one
   side, update the fixture and the other side. Mock code is loaded only when `?mock`
   is present, so it never reaches production users.
6. **Every record is public.** Events, groups, listeners *and subscriptions* are
   readable by anyone on the network. Never put private data in a record.
7. **Changing a lexicon is expensive.** Records already on the network keep the old
   shape. Add optional fields rather than changing or removing existing ones, and
   update `lexicons/`, the backend validators and the frontend schemas together.
   Positions (`lat`, `lng`) are strings, because lexicons have no float type.
8. **One product name, old record names.** The user-facing name is "Triton Event Feed"
   (`frontend/src/productName.js`; a test checks every file that spells it out). The
   record NSIDs stay `app.communitymap.*`, since renaming them would orphan existing
   records.
9. **`VITE_*` values are public**, and both `.env` files are validated at startup.
   Adding a variable means adding it to `.env.example`, `config.py` or
   `src/config.js`, and the tests for them.
10. **New third-party hosts must be added to the CSP**, or the browser blocks them.
    `e2e/tests/security.spec.js` fails if any page action breaks the policy.
11. **The Leaflet version is pinned by hash.** Changing it means changing
    `VITE_LEAFLET_JS_URL`, `VITE_LEAFLET_CSS_URL` and both integrity hashes together
    (`openssl dgst -sha384 -binary leaflet.js | openssl base64 -A`).
12. **The tile server must send `Access-Control-Allow-Origin`.** Tiles are requested
    as CORS images so the service worker can save them; without CORS, Chrome charges
    about 7 MB of quota per saved tile. OpenStreetMap's servers allow it.
13. **The service worker is plain JavaScript on purpose**, not a module and not
    minified. Its size has a budget, and on `localhost`/`127.0.0.1` it fetches app
    files network-first so you are not served stale code while developing. If you
    still see old behaviour, unregister it in DevTools → Application.
14. **"Near me" is computed in the browser**, from pages already loaded. The server
    never sees a user's location, so there is no server-side radius query.
15. **Times are shown in U.S. Pacific time** (`src/events/eventTimeZones.js`), whatever
    time zone the host typed them in.
16. **Notifications arrive only while the app is open** (SSE). Missed ones are
    caught up on reconnect. Web Push would be the next step.
17. **`docs/` is a symlink** into the separate Documentation-Notes repository (see
    [2.2](#22-clone-the-repositories)). Some notes there describe earlier designs;
    when they disagree with the code, the code wins.
18. **Unfinished features are marked `STUB(#<issue>)`.** CI fails on a `STUB` marker
    that names no issue.

## 6. Coding standards

These rules come from the team's guidelines, and most are enforced by lint rules or
tests, so a change that breaks them fails CI.

### 6.1 Rules for every change

- **Readable over clever.** Prefer clear, verbose names and documentation.
  Maintainability comes before brevity.
- **Small, single-purpose functions:** at most 50 lines of code each (blank lines and
  comments don't count), ideally 20–30.
- **Descriptive names everywhere:** `event`, not `e` or `ev`. Names must be at least
  3 characters (except `id`), and the abbreviations in
  [`shared/naming-abbreviations.json`](shared/naming-abbreviations.json) (`msg`,
  `btn`, …) are refused in both stacks.
- **No magic numbers or strings:** give each one a named constant.
- **Pass values in as parameters** instead of reading globals.
- **Code defensively:** validate and sanitize every input; fail with a clear message.
- **Every change comes with unit tests** that cover the expected behaviour and the edge
  cases, run independently, and mock external services. User-visible behaviour also
  gets a Playwright story.
- **Follow the existing style.** New code should look like the code around it.
- **When the PRD and the code don't answer a design question, ask** before building.

### 6.2 JavaScript

- Modern ES modules and syntax. If you have to use an older construct, justify it in a
  comment.
- Every function, method and class has a JSDoc block in this format:

  ```js
  /**
   * <brief description of the function or class>
   * @param {<type>} <param_name> - <description of the parameter>
   * @returns {<type>} - <description of the return value>
   */
  ```

- Beyond the 50-line limit, ESLint also caps each function at 20 statements,
  cyclomatic complexity 15 and nesting depth 4 (`frontend/lintRules.js`, shared with
  `e2e/`).
- `JSDOC_BACKLOG` in `frontend/eslint.config.js` is a ratchet: it is empty now. Never
  add files to it.
- Prettier formats everything; don't hand-format.

### 6.3 Python

- Every module, class and function has a docstring in this layout (the summary
  starts on the line after `"""`; `ruff` and `tests/test_docstring_style.py` check it):

  ```python
  """
  <brief description of the function or class>

  :param <param_name>: <description of the parameter>
  :returns: <description of the return value>
  """
  ```

  Generators use `:yields:`. `tests/test_docstring_completeness.py` fails on a missing
  `:param`, `:returns:` or `:yields:`.
- Type hints throughout; `pyright` must pass.
- Lines up to 79 characters; `ruff format` wraps them for you.
- Depend on the `Protocol`s in `store/base.py` and `notify/base.py`, not on the SQLite
  or SSE classes. Only `main.py` builds concrete classes.

### 6.4 Dependencies

- Use a well-maintained, widely used library rather than writing your own solution to
  an established problem, and **justify every new dependency** in the pull request.
- Versions are locked exactly. The frontend and e2e use `package-lock.json`
  (`npm ci --ignore-scripts` in CI, so no install scripts run). The backend uses
  `uv.lock`, exported to hash-pinned `requirements.lock` (runtime) and
  `requirements-dev.lock` (dev). After changing backend dependencies, regenerate
  both:

  ```bash
  cd backend
  uv export --frozen --no-dev --no-emit-project -o requirements.lock
  uv export --frozen --group dev --no-emit-project -o requirements-dev.lock
  ```

- Anything the first paint does not need must be lazy-loaded to stay inside the bundle
  budget.

### 6.5 What enforces what

| Rule | Frontend / e2e | Backend |
|---|---|---|
| Documentation on every function | ESLint `jsdoc/*` | `tests/test_docstring_completeness.py`, `tests/test_docstring_style.py` |
| Function size | ESLint `max-lines-per-function` (50), `max-statements`, `complexity`, `max-depth` | `tests/test_function_length.py` (50) |
| Naming | ESLint `id-length`, `id-denylist` | `tests/test_naming.py` |
| Formatting | Prettier | `ruff format` |
| Types | JSDoc types | `pyright` |
| Coverage floors (never lower them to pass) | `frontend/vitest.config.js`: statements 90, branches 87, functions 88, lines 90 | `backend/pyproject.toml`: 95 |
| First-download size | `npm run check-bundle-budget` | |
| Unfinished work names its issue | CI `stub-markers` job | CI `stub-markers` job |

## 7. Testing

### 7.1 Unit tests

- **Frontend:** Vitest with jsdom, in `frontend/tests/` (one file per module,
  `<module>.test.js`). `npm test` runs them; `npm run test:coverage` adds the coverage
  floors. Shared helpers live in `tests/helpers.js`; the service worker is tested
  through `tests/serviceWorkerHarness.js`, which runs `sw.js` in an isolated context
  with fake caches and network.
- **Backend:** pytest in `backend/tests/`. `pytest -q` runs them; `--cov` adds the
  coverage floor. Tests build against fakes of the Protocols (for example
  `tests/ingest_fakes.py`), never the real network.

### 7.2 End-to-end user stories (Playwright)

Each story in the PRD has a spec in `e2e/tests/`. `npm test` (in `e2e/`) runs
`serve.sh`, which builds the frontend and starts a fresh, seeded backend in demo mode
on port 8100. The stories run in two projects, desktop Chrome and a phone; the phone
runs the specs listed in `playwright.config.js`. Logins are answered by
route-intercepted fakes (`mockPasswordPds.js`, `mockOAuthServer.js`), so tests never
touch a real Bluesky account.

```bash
cd e2e
npm test               # every story, desktop + phone
npm run test:smoke     # just the smoke test
npm run report         # the HTML report (traces, screenshots) after a failure
```

| User story | Spec |
|---|---|
| Smoke: the shell renders and the feed loads, also on slow 3G | `smoke.spec.js` |
| A student discovers and filters events | `discover.spec.js` |
| Desktop and phone map experience: themes, panel and pins, quick date filters | `map-experience.spec.js` |
| The map never covers menus or toasts | `map-stacking.spec.js` |
| Create event: time zones, inline validation, unsaved-changes guard | `create-event.spec.js` |
| Last-minute Larry: moves the event, attendees notified live; edit and delete | `last-minute-larry.spec.js` |
| Host Henry: a Bluesky hashtag post syncs to the event | `host-henry.spec.js` |
| Tourist Timmy: directions and add to calendar | `directions-and-calendar.spec.js` |
| Groups: create a group, add events, open the group page | `groups.spec.js` |
| Publish an event and subscribe before it is indexed | `publish-and-subscribe.spec.js` |
| Live notifications for app-password users | `app-password-notifications.spec.js` |
| Event indexing: create, update and delete | `indexer.spec.js` |
| Events expire gracefully | `expiry.spec.js` |
| Offline: saved feed, events and tiles with the banner; writes explained; back online; installable | `offline.spec.js` |
| Log in with Bluesky (OAuth) | `oauth-login.spec.js` |
| Log in with an app password | `app-password-login.spec.js` |
| `?mock` mode behaves like the real app | `mock-mode.spec.js` |
| Small phones (280 and 320 px): everything fits | `mobile-layout.spec.js` |
| Nested rounded corners are concentric | `rounded-corners.spec.js` |
| Security: no Content-Security-Policy violations; a tampered map library is refused | `security.spec.js` |

Tips:

- Some tests are skipped on purpose: desktop-layout map tests on the phone, the
  phone's touch test on desktop, and the load-time measurement in normal runs.
- To simulate poor WiFi, call `throttle(page)` from `e2e/tests/network.js` before
  `page.goto`.
- On a failure, CI uploads the HTML report and traces as the `playwright-report`
  artifact. To check that this still works, run the CI workflow by hand (Actions →
  CI → Run workflow) with **Force the smoke test to fail** ticked. Locally:
  `E2E_FORCE_SMOKE_FAILURE=1 npm run test:smoke`.

### 7.3 Measuring load times

```bash
cd e2e && npm run measure:load-time
```

It runs five visits per profile (stable, slow 3G, offline repeat visit), prints a
Markdown table to paste into [3.7](#37-offline-support-and-performance), and attaches
`load-times.json` to the HTML report.

## 8. Workflow: issues, branches and pull requests

1. **Start from a GitHub issue.** Every piece of work has one; it states the user
   story, the requirements and the tests it needs.
2. **Branch from `main`**, named after the issue: `<issue number>-<short-title>`, for
   example `30-offline-support-and-caching`. Never commit straight to `main`; pushing
   to `main` deploys.
3. **Build it to the standards in [section 6](#6-coding-standards)**, with unit tests
   and, for user-visible behaviour, a Playwright story.
4. **Run every check in [2.6](#26-run-the-tests-and-checks)** before pushing.
5. **Open a pull request into `main`** using this format:

   ```markdown
   Developer: <your name>
   Closes #<issue number>

   ## Pull Request Summary

   2–3 sentences: what this PR is for, and which features or fixes it adds, changes
   or removes.

   ## Modifications

   Every module or part of the code changed to make this possible.
   ```

6. **CI must be green**, and SonarQube quality issues on new code should be fixed (or,
   when a finding is a reviewed false positive, explained in a comment).
7. **Merge** after review. The merge to `main` deploys automatically.

## 9. Deployment

### 9.1 How production runs

- **Hosting:** one Fly.io machine (`fly.toml`, app `triton-event-feed`, region `lax`)
  with a 1 GB volume at `/data` for the SQLite index. The machine never stops when
  idle, because it holds the Jetstream connection and the live notification streams.
- **Image:** the root `Dockerfile` builds the frontend and the backend into one image
  and sets the production settings (`IS_PROD`, `DATABASE_PATH=/data/...`,
  `JETSTREAM_ENABLED`).
- **Pipeline:** every push to `main` runs `fly-deploy.yml` (`flyctl deploy
  --remote-only`, with the `FLY_API_TOKEN` repository secret). Fly builds the image
  on its own builders, so the GitHub runner needs no Docker.
- **Settings:** non-secret settings (`PRODUCTION_SITE_URL`, `PLACE_SEARCH_BOUNDS`)
  live in `fly.toml`'s `[env]`; everything else comes from the `Dockerfile`'s `ENV`.
  The app needs **no secrets** today. If one is ever added, put it in `fly secrets`,
  never in `fly.toml`.
- **Health check:** `GET /api/health` answers `{"ok": true}`. When it stops answering,
  Fly stops sending traffic to the machine but does not restart it.
- **Downtime on deploy:** with one machine, each deploy stops the old machine before
  the new one starts, so the site is down for a few seconds. Open pages reconnect
  their notification streams on their own.

### 9.2 Setting up a new machine

Follow these steps to deploy to a Fly app that does not exist yet: a fork, a staging
copy, or a replacement for the live site. The live app needs none of this; it deploys
on every merge to `main`.

**1. Install `flyctl` and log in.**

```bash
brew install flyctl          # macOS; other systems: https://fly.io/docs/flyctl/install/
fly auth login
```

To work on the existing `triton-event-feed` app instead of a new one, ask whoever
owns it to add you to its Fly organization.

**2. Create the app.** App names are global across Fly, so pick an unused one. This
creates only the app; it does not touch `fly.toml` or deploy anything.

```bash
fly apps create <app-name>
```

**3. Point `fly.toml` at it.** Change two lines:

```toml
app = '<app-name>'
...
PRODUCTION_SITE_URL = 'https://<app-name>.fly.dev'
```

`PRODUCTION_SITE_URL` must be the exact https address people open. The OAuth client
id and the backend's own `did:web` identity are built from it, so with a wrong value
"Log in with Bluesky" and notifications fail. Change `primary_region` too if you want
a region other than `lax`; the volume in the next step must be in the same region.

**4. Create the volume** for the SQLite index. Its name must be `data`, to match
`[[mounts]] source` in `fly.toml`.

```bash
fly volumes create data --region lax --size 1
```

Fly warns that a single volume has no replica and asks you to confirm. Answer yes:
the app must run as exactly one machine ([section 5](#5-design-quirks-and-gotchas),
quirk 2), so one volume is intended.

**5. Deploy.**

```bash
fly deploy --ha=false
```

`--ha=false` makes Fly create one machine rather than a standby pair. The first
build takes a few minutes.

**6. Check it.**

```bash
fly status                   # exactly one machine, state "started"
fly volumes list             # the "data" volume, attached to that machine
curl https://<app-name>.fly.dev/api/health
```

If `fly status` shows more than one machine, run `fly scale count 1`. Then open these
in a browser:

- `https://<app-name>.fly.dev/oauth-client-metadata.json`: a JSON document whose
  `client_id` is that same address. A 404 means `PRODUCTION_SITE_URL` is missing.
- `https://<app-name>.fly.dev/.well-known/did.json`: a DID document for
  `did:web:<app-name>.fly.dev`.

Then log in with Bluesky and post a test event. It should appear in the feed within a
few seconds, once Jetstream has delivered it.

**7. Turn on automatic deploys.** Create a deploy token that can manage only this app,
and save it as the repository's `FLY_API_TOKEN` secret:

```bash
fly tokens create deploy --name github-actions --expiry 8760h
gh secret set FLY_API_TOKEN --repo <owner>/<repo>    # paste the whole token
```

Paste the whole token, including the `FlyV1 ` at its start. Otherwise use the
repository's Settings → Secrets and variables → Actions page. `8760h` is one year:
when the token expires, deploys fail at the `flyctl deploy` step until you create a
new token and replace the secret. From then on, every push to `main` deploys.

> **A new machine starts with an empty index.** The backend reads Jetstream from the
> moment it first starts. It does not go back for records written before then, so
> events posted earlier will not appear on a new machine. To move the live site
> without losing its events, copy the old volume's `/data/communitymap.db` to the new
> one before you switch over. Do not run `seed.py` in production: it adds sample
> events.

### 9.3 Looking after the machine

| Task | Command |
|---|---|
| Is it running? How many machines? | `fly status` |
| Follow the server's logs | `fly logs` |
| Machines and their volumes | `fly machine list`, `fly volumes list` |
| Open a shell on the machine | `fly ssh console` |
| Restart it (e.g. the health check is failing) | `fly machine restart <machine id>` |
| Daily volume snapshots | `fly volumes snapshots list <volume id>` |
| Restore the index from a snapshot | `fly volumes create data --region lax --snapshot-id <snapshot id>`; Fly's [volume guide](https://fly.io/docs/volumes/volume-manage/) covers moving the machine onto it |
| Back to one machine after a scale-up | `fly scale count 1` |

If the logs show the process being killed for running out of memory, raise `memory`
under `[[vm]]` in `fly.toml` and merge that change; the deploy applies it.

### 9.4 Moving to a custom domain

1. Add the domain to the app with `fly certs add <domain>` and create the DNS records
   it prints. `fly certs show <domain>` reports when the certificate is ready.
2. Change `PRODUCTION_SITE_URL` in `fly.toml` to `https://<domain>` and merge it.
3. Check that `https://<domain>/oauth-client-metadata.json` loads, and that its
   `client_id` uses the new domain, before testing a login.

The backend's `did:web` identity moves to the new domain with it. Logins are stored
per site, so everyone logs in again on the new domain.

## 10. Configuration reference

The full, commented lists are in `backend/.env.example` and `frontend/.env.example`.
The ones you are most likely to touch:

| Variable | Where | Purpose |
|---|---|---|
| `DEV_MODE` | backend | `true` turns on demo mode (Dev login, `POST /api/dev/records`). Never in production |
| `JETSTREAM_ENABLED` | backend | `true` indexes real records from the network |
| `PRODUCTION_SITE_URL` | backend | the site's exact public address; the OAuth client id and the backend's `did:web` come from it |
| `DATABASE_PATH` | backend | the SQLite file |
| `FRONTEND_DIR` | backend | the built frontend to serve (`../frontend/dist`) |
| `DEV_CORS_ORIGINS` | backend | origins allowed to call the API in development |
| `ICAL_FEED_URLS` | backend | iCal feeds to import in the background |
| `EXPIRY_GRACE_SECONDS`, `EXPIRY_PURGE_DAYS` | backend | how long ended events stay visible and stored |
| `PLACE_SEARCH_URL`, `PLACE_SEARCH_BOUNDS` | backend | the place search service and the area it suggests from; unset bounds turn suggestions off |
| `CAMPUS_BUILDINGS_DIR` | backend | building lists for "WLH 2005"-style locations (see `backend/places/campus_buildings/README.md` to add a campus) |
| `VITE_API_BASE_URL` | frontend | where the API is; empty means the same origin |
| `VITE_MAP_TILE_URL`, `VITE_MAP_TILE_ATTRIBUTION` | frontend | map tiles and their required credit; change together |
| `VITE_LEAFLET_*` | frontend | the map library's URLs and integrity hashes; change together |
| `VITE_MAP_CENTER_LAT`, `VITE_MAP_CENTER_LNG`, `VITE_MAP_DEFAULT_ZOOM` | frontend | where the map starts |

## 11. Further reading

In the Documentation-Notes repository (`docs/projects/triton-event-feed/`, through the
`docs/` symlink):

- `AT_PROTOCOL_GLOSSARY.md`: start here if DID, PDS or "record" are new to you
- `ARCHITECTURE.md`: infrastructure diagram and code layout
- `CONTRACTS.md`: API and record contracts
- `DECISIONS.md`: design decisions and their trade-offs
- `ADR/`: architecture decision records (AppView storage and ingestion, single
  backend instance, vanilla JS, FastAPI, the event lexicon, …)
- `TEAM.md`: how the original work was split

In this repository:

- [PRD.md](PRD.md): product requirements and user stories
- [lexicons/](lexicons/): record schemas
- [shared/README.md](shared/README.md): files both halves read
- [backend/places/campus_buildings/README.md](backend/places/campus_buildings/README.md):
  adding a campus's building list

  You can also find additional documentation [here](https://documentation-notes.pages.dev/projects/triton-event-feed/)
