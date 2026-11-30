# ADR 0002: AppView storage and Jetstream ingestion

## Status

Accepted (2026-11-29)

## Context

The AppView must index public event records from hosts' PDSs, survive restarts, and run within the free-tier hosting constraint in PRD 5.2. The index must not collect students' locations (PRD 5.3).

## Decision

- Subscribe to Jetstream's JSON WebSocket feed for `app.communitymap.event` and listener records. Post records are requested only for DIDs with active listeners.
- Validate event records against the shared `lexicons/app/communitymap/event.json` validator before indexing. Invalid records are logged and skipped.
- Store indexed events, derived search/filter columns, Jetstream cursors, and propagation samples in SQLite. Use a single local database file with WAL mode; this keeps hosting and operations free-tier compatible for the single-campus MVP.
- Persist a propagation sample for each first-seen event version, measured as `indexedAt - createdAt`. URI and CID provide an idempotency key so Jetstream replay does not add duplicate samples.
- Reconnect from the persisted Jetstream cursor with a short replay window. Processing failures are allowed to disconnect/retry without advancing past the failed message.
- Store only event record locations. No user location is requested, transmitted to the backend, or written to the index.

## Consequences

- SQLite is suitable for the single-instance MVP but does not support horizontal writes across multiple AppView instances. `EventStore` isolates this implementation so a managed database can replace it if scale or hosting constraints change.
- Jetstream replay may reprocess recent commits; event upserts and propagation sample keys are idempotent.
- Propagation time uses the record's `createdAt` timestamp and can reflect clock skew from the publisher.
- A persistent volume is required in production; an ephemeral container filesystem would lose both the index and cursor.
