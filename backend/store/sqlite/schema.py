"""
The current layout of the SQLite index (tables and indexes).

Every statement is CREATE ... IF NOT EXISTS, so running the script on a
database that already has the current layout changes nothing, and running it
after store/sqlite/migrations.py has upgraded an older database adds any
table that layout lacked. Older layouts are never described here: changing
an existing table needs a new numbered step in migrations.py, so databases
that already exist are upgraded in place.
"""

from __future__ import annotations

import sqlite3

CURRENT_LAYOUT_SQL = """
CREATE TABLE IF NOT EXISTS events (
    uri TEXT PRIMARY KEY,
    cid TEXT,
    author_did TEXT NOT NULL,
    author_handle TEXT,
    source TEXT NOT NULL,
    record TEXT NOT NULL,
    search TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    lat REAL,
    lng REAL,
    group_uri TEXT,
    source_url TEXT,
    indexed_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_order ON events (starts_at, uri);
CREATE INDEX IF NOT EXISTS events_newest ON events (created_at DESC, uri DESC);
CREATE INDEX IF NOT EXISTS events_coords ON events (lat, lng);
CREATE INDEX IF NOT EXISTS events_ends ON events (ends_at);
CREATE INDEX IF NOT EXISTS events_group_uri ON events (group_uri);
CREATE INDEX IF NOT EXISTS events_author ON events (author_did);
CREATE TABLE IF NOT EXISTS event_tags (
    uri TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (uri, tag)
);
CREATE INDEX IF NOT EXISTS event_tags_tag ON event_tags (tag);
CREATE TABLE IF NOT EXISTS updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_uri TEXT NOT NULL,
    text TEXT NOT NULL,
    source_uri TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS updates_event ON updates (event_uri);
-- One row per app.communitymap.group record (uri is the record's AT URI);
-- name is copied out of the record so lists can be ordered by it.
CREATE TABLE IF NOT EXISTS groups (
    uri TEXT PRIMARY KEY,
    cid TEXT,
    author_did TEXT NOT NULL,
    author_handle TEXT,
    name TEXT NOT NULL,
    record TEXT NOT NULL,
    indexed_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS groups_author ON groups (author_did, name);
CREATE TABLE IF NOT EXISTS listeners (
    uri TEXT PRIMARY KEY,
    author_did TEXT NOT NULL,
    record TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS listeners_did ON listeners (author_did);
-- One row per app.communitymap.subscription record (uri is the record's own
-- AT URI); subscriber_did is the account that saved it.
CREATE TABLE IF NOT EXISTS subscription_records (
    uri TEXT PRIMARY KEY,
    subscriber_did TEXT NOT NULL,
    event_uri TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS subscription_records_event
    ON subscription_records (event_uri);
CREATE INDEX IF NOT EXISTS subscription_records_subscriber
    ON subscription_records (subscriber_did);
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscriber_did TEXT NOT NULL,
    event_uri TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_subscriber
    ON notifications (subscriber_did, id);
CREATE TABLE IF NOT EXISTS cursors (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
-- Campus buildings by the code written before a room number ("WLH" in
-- "WLH 2005"), loaded at startup from the building lists in
-- CAMPUS_BUILDINGS_DIR (one file per campus; campus is the file's name).
CREATE TABLE IF NOT EXISTS campus_buildings (
    campus TEXT NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    PRIMARY KEY (campus, code)
);
CREATE TABLE IF NOT EXISTS propagation_metrics (
    event_uri TEXT NOT NULL,
    cid TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    indexed_at TEXT NOT NULL,
    PRIMARY KEY (event_uri, cid)
);
"""


def create_current_layout(connection: sqlite3.Connection) -> None:
    """
    Create every table and index of the current layout that is missing.

    :param connection: the database, already upgraded by run_migrations.
    """
    connection.executescript(CURRENT_LAYOUT_SQL)
