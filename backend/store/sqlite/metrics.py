"""
The PropagationMetrics role on SQLite: how long each event version took to
travel from its host's account to our index (PRD 3.1.2).
"""

from __future__ import annotations

from datetime import datetime

from store.sqlite.database import SqliteRole
from store.sqlite.timestamps import to_iso

# A propagation sample is kept once per (event_uri, cid): replaying the same
# commit after a reconnect must not add a second sample for one version.
INSERT_PROPAGATION_SQL = (
    "INSERT OR IGNORE INTO propagation_metrics"
    " (event_uri, cid, duration_ms, indexed_at) VALUES (?, ?, ?, ?)"
)
# Stored in place of a missing CID (the primary key column cannot be NULL).
MISSING_CID = ""
# Publisher clock skew can make a sample negative; it is saved as this.
SHORTEST_PROPAGATION_MILLISECONDS = 0


class SqlitePropagationMetrics(SqliteRole):
    """
    PropagationMetrics (store/base.py) on a shared SqliteDatabase.
    """

    def record_propagation(
        self,
        event_uri: str,
        event_cid: str | None,
        propagation_milliseconds: int,
        indexed_at: datetime,
    ) -> None:
        """
        Save one propagation sample, once per event version.

        Saving the same (event_uri, event_cid) again keeps the first sample,
        so a Jetstream replay of the same commit does not add a duplicate.

        :param event_uri: the event's AT URI.
        :param event_cid: the record version's fingerprint (CID), or None
            when the commit did not carry one.
        :param propagation_milliseconds: time from the record's createdAt to
            indexing; a negative value (publisher clock skew) is saved as 0.
        :param indexed_at: when the event was indexed.
        """
        with self.database.transaction() as connection:
            connection.execute(
                INSERT_PROPAGATION_SQL,
                (
                    event_uri,
                    event_cid or MISSING_CID,
                    max(
                        propagation_milliseconds,
                        SHORTEST_PROPAGATION_MILLISECONDS,
                    ),
                    to_iso(indexed_at),
                ),
            )
