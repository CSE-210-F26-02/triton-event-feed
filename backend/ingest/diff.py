"""
Readable descriptions of what changed between two versions of an event.

When a host edits an event, its subscribers get a message such as
"Time changed: Thu Nov 12 18:00 UTC → Thu Nov 12 19:00 UTC". This module
only builds that wording; it does not store or send anything, so every
ingest path (Jetstream and iCal) shares the same messages.
"""

from __future__ import annotations

from datetime import UTC, datetime

from models import EventRecord, StrongRef, group_label

# Joins several change lines into the one message a subscriber receives.
DIFF_SEPARATOR = "; "

_TIME_FORMAT = "%a %b %d %H:%M UTC"
_NO_VALUE = "none"


def _format_time(moment: datetime) -> str:
    """
    Format a time for a change message.

    :param moment: the time to format.
    :returns: e.g. "Thu Nov 12 18:00 UTC".
    """
    return moment.astimezone(UTC).strftime(_TIME_FORMAT)


def _format_list(items: list[str]) -> str:
    """
    Join items with commas, for a change message.

    :param items: e.g. ["food", "free"].
    :returns: e.g. "food, free", or "none" for an empty list.
    """
    return ", ".join(items) or _NO_VALUE


def _format_group(group: StrongRef | None) -> str:
    """
    Name a group for a change message.

    :param group: the event's group link, or None.
    :returns: its label (the group record's key: a change message is built
        from the two records alone, without the group's indexed name), or
        "none".
    """
    return group_label(group.uri) if group else _NO_VALUE


def _changed(label: str, old_value: str, new_value: str) -> str:
    """
    Format one "Label changed: old → new" line.

    :param label: what changed, e.g. "Time".
    :param old_value: the old value, already formatted.
    :param new_value: the new value, already formatted.
    :returns: the line.
    """
    return f"{label} changed: {old_value} → {new_value}"


def _time_changes(
    old_record: EventRecord, new_record: EventRecord
) -> list[str]:
    """
    Describe a change of start time (or, failing that, end time).

    :param old_record: the event as it was stored.
    :param new_record: the event as it is now.
    :returns: one change line, or [] when the times are the same.
    """
    if old_record.starts_at != new_record.starts_at:
        return [
            _changed(
                "Time",
                _format_time(old_record.starts_at),
                _format_time(new_record.starts_at),
            )
        ]
    if old_record.ends_at != new_record.ends_at:
        return [
            _changed(
                "End time",
                _format_time(old_record.ends_at),
                _format_time(new_record.ends_at),
            )
        ]
    return []


def _location_changes(
    old_record: EventRecord, new_record: EventRecord
) -> list[str]:
    """
    Describe a change of place name (or, failing that, any details).

    :param old_record: the event as it was stored.
    :param new_record: the event as it is now.
    :returns: one change line, or [] when the location is the same.
    """
    if old_record.location.name != new_record.location.name:
        return [
            _changed(
                "Location",
                old_record.location.name or _NO_VALUE,
                new_record.location.name or _NO_VALUE,
            )
        ]
    if old_record.location != new_record.location:
        return ["Location details updated"]
    return []


def diff_events(old_record: EventRecord, new_record: EventRecord) -> list[str]:
    """
    List, in readable words, what changed between two versions of an event.

    :param old_record: the event as it was stored.
    :param new_record: the event as it is now.
    :returns: one line per change, e.g. "Name changed: A → B"; empty when
        nothing people can see has changed.
    """
    changes: list[str] = []
    if old_record.name != new_record.name:
        changes.append(_changed("Name", old_record.name, new_record.name))
    changes += _time_changes(old_record, new_record)
    changes += _location_changes(old_record, new_record)
    if old_record.description != new_record.description:
        changes.append("Description updated")
    if old_record.tags != new_record.tags:
        changes.append(
            _changed(
                "Tags",
                _format_list(old_record.tags),
                _format_list(new_record.tags),
            )
        )
    if old_record.group != new_record.group:
        changes.append(
            _changed(
                "Group",
                _format_group(old_record.group),
                _format_group(new_record.group),
            )
        )
    return changes
