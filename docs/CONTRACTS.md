# Contracts

The interfaces every module builds against. Change these only by agreement.

| Contract | File |
|---|---|
| Record schemas (on users' PDS) | `lexicons/` |
| Domain models | `backend/app/models.py` |
| Storage interface | `backend/app/store/base.py` |
| Notifier interface | `backend/app/notify/base.py` |
| HTTP API | this file |

## HTTP API (JSON, camelCase)

`EventView` = `IndexedEvent` fields flattened: `{uri, cid, authorDid, authorHandle, source,
name, description, startsAt, endsAt, location:{name,address,lat,lng}, tags, group, groupUri,
sourceUrl, createdAt, indexedAt, updatedAt, status}` where:
- `status` is `upcoming | live | ending_soon | ended` (`ending_soon` = ending within 1h;
  `ended` = `now >= endsAt`, still returned by `GET /api/event` until purged).
- `group` is the resolved name of the referenced `app.communitymap.group` record (falling back
  to its URI if not indexed yet), a legacy string, or `null`.
- `groupUri` is the `at://` URI of the referenced group record when `group` is a `strongRef`,
  else `null`.

`GroupView` = `IndexedGroup` fields flattened: `{uri, cid, authorDid, authorHandle, name,
description, createdAt, indexedAt, updatedAt, eventCount}` where `eventCount` is the count
of active events referencing this group.

All read endpoints under `/api/events`, `/api/event`, `/api/tags`, `/api/groups`,
`/api/groups/records`, and `/api/group` set `ETag` + `Cache-Control: no-cache` and return
`304 Not Modified` when `If-None-Match` matches.

| Method | Path | Body / Query | Returns |
|---|---|---|---|
| GET | `/api/health` | | `{ok:true}` |
| GET | `/api/config` | | `{devMode, jetstreamEnabled, eventNsid, listenerNsid, groupNsid}` |
| GET | `/api/events` | `tag` (repeatable) / `tags` (comma-separated or repeatable, match any), `group` (group `at://` URI or legacy string, max 500), `q`, `before`, `after` (ISO; defaults to `now - expiry_grace_s`), `bbox` (`west,south,east,north`), `sort` (`soonest` \| `newest`), `limit` (1–100, default 20), `cursor` (sort-bound) | `{events:[EventView], cursor}` (400 on invalid/mismatched cursor, 422 on invalid bbox) |
| GET | `/api/event` | `uri` | `EventView & {updates:[{text,sourceUri,createdAt}]}` (includes unpurged ended events with `status:"ended"`) or 404 |
| GET | `/api/tags` | | `[{value,count}]` (active events respecting grace window) |
| GET | `/api/groups` | | `[{value,count}]` (active events respecting grace window; `value` is the group `at://` URI or legacy string) |
| GET | `/api/groups/records` | `author` (optional DID) | `[GroupView]` sorted by `name, uri` |
| GET | `/api/group` | `uri` | `GroupView` or 404 |
| POST | `/api/subscriptions` | `{subscriberId, eventUri}` | 204 |
| DELETE | `/api/subscriptions` | `{subscriberId, eventUri}` | 204 |
| GET | `/api/subscriptions` | `subscriberId` | `[eventUri]` |
| GET | `/api/notifications` | `subscriberId`, `since` (id) | `[Notification]` |
| GET | `/api/notifications/stream` | `subscriberId` | SSE, `data: <Notification JSON>` per message |
| POST | `/api/import/ical` | `{url}` | `{imported:n}` |
| POST | `/api/dev/records` | Jetstream-shaped commit JSON (dev mode only) | `{ok:true}` |

Location privacy: the API never receives the user's position. "Near me" sorting happens in
the browser.

## Writes

Clients write directly to the user's PDS (`com.atproto.repo.createRecord` / `putRecord` /
`deleteRecord`) with collection `app.communitymap.event`, `app.communitymap.group`, or
`app.communitymap.listener`. The backend only *reads* the network (Jetstream) and builds the
index. In dev mode the frontend posts the same commit shape to `/api/dev/records` instead.

Group ownership (MVP): an event's `group` `strongRef` (`{uri, cid}`) is only accepted when
`group.uri` belongs to the event author's own DID (`at://<authorDid>/app.communitymap.group/...`).
References to groups owned by another DID are stripped to `null` during ingest.

## Jetstream commit shape (input to ingest, and to `/api/dev/records`)

```json
{"did":"did:plc:abc","time_us":1731300000000000,"kind":"commit",
 "commit":{"operation":"create|update|delete",
           "collection":"app.communitymap.event|app.communitymap.group|app.communitymap.listener",
           "rkey":"3k...","cid":"bafy...","record":{...}}}
