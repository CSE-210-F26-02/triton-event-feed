"""
Business rules about events that depend on no HTTP, storage or ingest code:
event_lifecycle.py says when an event is upcoming, live, ending soon or
ended, and until when an ended event is still listed. The API (api/) and
the background jobs (jobs/) both use it, so each rule lives in one place.
"""
