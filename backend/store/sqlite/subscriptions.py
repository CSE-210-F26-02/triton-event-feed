"""
The SubscriptionIndex role on SQLite: one row per app.communitymap
.subscription record, which a user saves in their own account.
"""

from __future__ import annotations

from store.sqlite.database import SqliteRole


class SqliteSubscriptionIndex(SqliteRole):
    """
    SubscriptionIndex (store/base.py) on a shared SqliteDatabase.
    """

    def save_subscription(
        self, record_uri: str, subscriber_did: str, event_uri: str
    ) -> None:
        """
        Remember one subscription record (create, or replace on update).

        :param record_uri: the subscription record's own AT URI.
        :param subscriber_did: the account that saved it (the subscriber).
        :param event_uri: the event it follows (its AT URI).
        """
        with self.database.transaction() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO subscription_records (uri,"
                " subscriber_did, event_uri) VALUES (?, ?, ?)",
                (record_uri, subscriber_did, event_uri),
            )

    def delete_subscription(self, record_uri: str) -> None:
        """
        Forget one subscription record (idempotent).

        :param record_uri: the subscription record's own AT URI.
        """
        with self.database.transaction() as connection:
            connection.execute(
                "DELETE FROM subscription_records WHERE uri = ?",
                (record_uri,),
            )

    def delete_subscriptions_to(self, event_uri: str) -> None:
        """
        Forget every subscription to an event (e.g. once it has ended).

        :param event_uri: the event's id (its AT URI).
        """
        with self.database.transaction() as connection:
            connection.execute(
                "DELETE FROM subscription_records WHERE event_uri = ?",
                (event_uri,),
            )

    def subscribers_of(self, event_uri: str) -> list[str]:
        """
        Return every account subscribed to an event, once each.

        :param event_uri: the event's id (its AT URI).
        :returns: the subscribers' DIDs, sorted.
        """
        rows = self.database.fetch_all(
            "SELECT DISTINCT subscriber_did FROM subscription_records"
            " WHERE event_uri = ? ORDER BY subscriber_did",
            (event_uri,),
        )
        return [row["subscriber_did"] for row in rows]

    def subscriptions_of(self, subscriber_did: str) -> list[str]:
        """
        Return every event an account is subscribed to, once each.

        :param subscriber_did: the subscriber's DID.
        :returns: the events' ids (AT URIs), sorted.
        """
        rows = self.database.fetch_all(
            "SELECT DISTINCT event_uri FROM subscription_records"
            " WHERE subscriber_did = ? ORDER BY event_uri",
            (subscriber_did,),
        )
        return [row["event_uri"] for row in rows]
