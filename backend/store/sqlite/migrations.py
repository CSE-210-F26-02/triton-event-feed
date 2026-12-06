"""
Numbered upgrade steps for databases made by older versions of the store.

The layout version of a database is SQLite's PRAGMA user_version. Opening a
database runs, in order, every step numbered above its stored version, each
in its own transaction together with raising user_version to its number; then
schema.create_current_layout adds whatever tables are still missing. So a new
database, and a database of any older version, end with the same layout.

Every step is written to be safe on a database that does not have the tables
it changes (a new database runs every step before its tables exist).

To change the layout: add the next number to MIGRATIONS, write its step
here, and update schema.CURRENT_LAYOUT_SQL to the resulting layout.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable

from atproto_ids import is_own_group
from models import EventRecord
from store.sqlite.event_rows import record_json
from store.sqlite.search_text import build_search_text

type MigrationStep = Callable[[sqlite3.Connection], None]

# Tables of the flat lexicon (before version 2), whose events can no longer be
# read. The index can always be rebuilt (the events themselves live in their
# hosts' accounts), so the network and seed.py refill them.
FLAT_LEXICON_EVENT_TABLES = ("events", "event_tags", "updates")
# Anonymous client subscriptions from before subscriptions became records in
# each user's account (#19); no client can use them any more. Their
# replacement is subscription_records.
RETIRED_ANONYMOUS_SUBSCRIPTIONS_TABLE = "subscriptions"
# (table, old column name, new column name) renamed by version 4.
VERSION_4_COLUMN_RENAMES = (
    ("events", "grp", "group_uri"),
    ("notifications", "subscriber_id", "subscriber_did"),
)
# Indexes named after the version 4 renamed columns; dropped, and recreated
# under the new names by schema.CURRENT_LAYOUT_SQL.
VERSION_4_RENAMED_INDEXES = ("events_grp", "notifications_sub")


def table_exists(connection: sqlite3.Connection, table_name: str) -> bool:
    """
    Check whether the database has a table.

    :param connection: the database.
    :param table_name: the table to look for.
    :returns: True when the table exists.
    """
    found_row = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table_name,),
    ).fetchone()
    return found_row is not None


def column_names(connection: sqlite3.Connection, table_name: str) -> set[str]:
    """
    List the columns of a table.

    :param connection: the database.
    :param table_name: the table (a trusted constant, never user input).
    :returns: the column names; empty when the table does not exist.
    """
    rows = connection.execute(f"PRAGMA table_info({table_name})").fetchall()
    return {row["name"] for row in rows}


def upgrade_to_nested_lexicon(connection: sqlite3.Connection) -> None:
    """
    Version 2: events follow the nested lexicon
    (docs/projects/triton-event-feed/ADR/Event-Lexicon.md): location.lat/lng
    are required, group is a strongRef whose AT URI has its own column, and
    source_url is index metadata for iCal events, not part of the record.

    Events stored by the flat lexicon cannot be read, so their tables are
    dropped (only when an events table exists, as before numbered steps).
    The anonymous subscriptions table, retired before version 2 existed, is
    dropped too.

    :param connection: the database, inside this step's transaction.
    """
    if table_exists(connection, "events"):
        for table_name in FLAT_LEXICON_EVENT_TABLES:
            connection.execute(f"DROP TABLE IF EXISTS {table_name}")
    connection.execute(
        f"DROP TABLE IF EXISTS {RETIRED_ANONYMOUS_SUBSCRIPTIONS_TABLE}"
    )


def add_address_to_search_text(connection: sqlite3.Connection) -> None:
    """
    Version 3: the search column also holds the location's address.

    Rebuilds every event's search column from its stored record (with
    build_search_text, the one place it is defined); the events stay indexed.

    :param connection: the database, inside this step's transaction.
    """
    if not table_exists(connection, "events"):
        return
    rows = connection.execute("SELECT uri, record FROM events").fetchall()
    for row in rows:
        record = EventRecord.model_validate(json.loads(row["record"]))
        connection.execute(
            "UPDATE events SET search = ? WHERE uri = ?",
            (build_search_text(record), row["uri"]),
        )


def rename_columns_to_descriptive_names(
    connection: sqlite3.Connection,
) -> None:
    """
    Version 4: events.grp becomes group_uri, and notifications.subscriber_id
    becomes subscriber_did (the name subscription_records already uses).

    SQLite's RENAME COLUMN keeps every row. The indexes named after the old
    columns are dropped; the current layout recreates them under new names.

    :param connection: the database, inside this step's transaction.
    """
    for index_name in VERSION_4_RENAMED_INDEXES:
        connection.execute(f"DROP INDEX IF EXISTS {index_name}")
    for table_name, old_column, new_column in VERSION_4_COLUMN_RENAMES:
        if old_column in column_names(connection, table_name):
            connection.execute(
                f"ALTER TABLE {table_name}"
                f" RENAME COLUMN {old_column} TO {new_column}"
            )


def drop_foreign_group_links(connection: sqlite3.Connection) -> None:
    """
    Version 5: events keep only groups their own author created (#17).

    Before groups were indexed, an event's group could name any record. The
    ingest now drops a group the event's author does not own; this step
    applies the same rule (atproto_ids.is_own_group) to the events already
    indexed, removing the group from both the group_uri column and the stored
    record. The events themselves stay indexed.

    :param connection: the database, inside this step's transaction.
    """
    if not table_exists(connection, "events"):
        return
    rows = connection.execute(
        "SELECT uri, author_did, group_uri, record FROM events"
        " WHERE group_uri IS NOT NULL"
    ).fetchall()
    for row in rows:
        if is_own_group(row["group_uri"], row["author_did"]):
            continue
        record = EventRecord.model_validate(json.loads(row["record"]))
        connection.execute(
            "UPDATE events SET group_uri = NULL, record = ? WHERE uri = ?",
            (
                record_json(record.model_copy(update={"group": None})),
                row["uri"],
            ),
        )


# Upgrade steps by the layout version they produce, applied in order.
MIGRATIONS: dict[int, MigrationStep] = {
    2: upgrade_to_nested_lexicon,
    3: add_address_to_search_text,
    4: rename_columns_to_descriptive_names,
    5: drop_foreign_group_links,
}
# The layout version a database has once it is open.
SCHEMA_VERSION = max(MIGRATIONS)


class UnsupportedSchemaVersionError(RuntimeError):
    """
    The database was written by a newer version of the store, whose layout
    this code does not know; opening it could damage it.
    """


def stored_schema_version(connection: sqlite3.Connection) -> int:
    """
    Read the layout version recorded in a database.

    :param connection: the database.
    :returns: its PRAGMA user_version (0 for a new database).
    """
    return int(connection.execute("PRAGMA user_version").fetchone()[0])


def _apply_migration_step(
    connection: sqlite3.Connection, target_version: int, step: MigrationStep
) -> None:
    """
    Run one upgrade step and record its version, all in one transaction.

    :param connection: the database.
    :param target_version: the layout version the step produces.
    :param step: the step to run.
    """
    connection.execute("BEGIN")
    with connection:  # commits, or rolls the step back if it raises
        step(connection)
        connection.execute(f"PRAGMA user_version = {int(target_version)}")


def run_migrations(connection: sqlite3.Connection) -> list[int]:
    """
    Upgrade a database from its stored layout version to SCHEMA_VERSION.

    :param connection: the database, not yet used by anything else.
    :returns: the versions of the steps that ran, in order.
    :raises UnsupportedSchemaVersionError: when the database is newer than
        SCHEMA_VERSION.
    """
    stored_version = stored_schema_version(connection)
    if stored_version > SCHEMA_VERSION:
        raise UnsupportedSchemaVersionError(
            f"database layout version {stored_version} is newer than"
            f" {SCHEMA_VERSION}, the newest this code knows"
        )
    applied_versions = []
    for target_version in sorted(MIGRATIONS):
        if target_version > stored_version:
            step = MIGRATIONS[target_version]
            _apply_migration_step(connection, target_version, step)
            applied_versions.append(target_version)
    return applied_versions
