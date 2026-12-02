"""
What every record validator in this package shares: finding and reading
lexicon files, the error a broken record raises, the AT Protocol datetime
format, and the two ways a lexicon measures text.

Each record type's lexicon (its schema) is a JSON file under lexicons/ at
the repo root, at the path its NSID spells: app.communitymap.event lives in
lexicons/app/communitymap/event.json. Standard AT Protocol lexicons that
ours point at (com.atproto.repo.strongRef) live in lexicon/standard/, at the
same kind of path. The validators read every rule from those files, so no
limit is ever copied into Python. (Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md)

Background for newcomers: why no lexicon library
------------------------------------------------
The frontend validates with Bluesky's own engine (@atproto/lexicon). No
Python package does the same job faithfully, so lexicon/schema_checker.py
walks the lexicon JSON itself. What was checked (December 2026):

- The atproto SDK (already a dependency): atproto_lexicon only parses a
  lexicon document into Python objects; nothing validates a record against
  one. Its generated models apply maxLength as a character count (the spec
  says UTF-8 bytes) and ignore maxGraphemes, and they exist only for
  Bluesky's own lexicons.
- lexrpc 3.0 (PyPI, one maintainer): it does validate records, but it
  stops at the first problem (we report every one), counts graphemes with
  the `grapheme` package's Unicode 13 table (the `regex` package we use is
  current), accepts datetimes this backend has always refused (no seconds,
  "-00:00"), checks the cid format more strictly than we do, and installs
  18 more packages (requests, websockets, CBOR codecs) the backend does not
  need. Adopting it would change which records are accepted.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from functools import cache
from pathlib import Path
from typing import Any

import regex

# backend/lexicon/common.py -> parents[2] is the repo root. Resolving from
# this file (not the current folder) means it works wherever Python runs.
LEXICONS_DIRECTORY = Path(__file__).resolve().parents[2] / "lexicons"
# Standard AT Protocol lexicons that our own ones reference.
STANDARD_LEXICONS_DIRECTORY = Path(__file__).resolve().parent / "standard"
# Where find_lexicon looks for a lexicon, in this order.
LEXICON_DIRECTORIES = (LEXICONS_DIRECTORY, STANDARD_LEXICONS_DIRECTORY)
LEXICON_FILE_SUFFIX = ".json"
NSID_SEPARATOR = "."
# An NSID is dot-separated segments of letters, digits and hyphens, e.g.
# "app.communitymap.event"; nothing else may reach the file path.
_NSID_RE = re.compile(r"^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$")
# The name of the definition a record type's lexicon describes it with.
MAIN_DEFINITION = "main"

# The datetime format every AT Protocol record uses:
# "2026-12-01T18:00:00.000Z" or "...-08:00".
# Uppercase T, seconds required, fractional seconds optional, and a timezone
# (Z or +HH:MM / -HH:MM) required.
_DATETIME_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$"
)
# "-00:00" means "timezone unknown" in RFC 3339, which records may not use.
_UNKNOWN_TIMEZONE_SUFFIX = "-00:00"
# Python keeps at most this many digits of fractional seconds.
_PYTHON_FRACTION_DIGITS = 6
DATETIME_EXAMPLE = "2026-12-01T18:00:00.000Z"

# One character as a person sees it (an extended grapheme cluster).
_GRAPHEME_PATTERN = regex.compile(r"\X")


class InvalidRecord(ValueError):
    """
    A record that breaks its lexicon. Every parse_* function in this package
    raises it (or a subclass naming the record type), so callers handle all
    record types the same way.

    :ivar problems: one readable message per broken rule.
    """

    def __init__(self, problems: list[str]) -> None:
        """
        Create the error.

        :param problems: one readable message per broken rule.
        """
        super().__init__("; ".join(problems))
        self.problems = problems


def lexicon_path(
    nsid: str, lexicons_directory: Path = LEXICONS_DIRECTORY
) -> Path:
    """
    Find the file that holds a record type's lexicon.

    :param nsid: the record type, e.g. "app.communitymap.event".
    :param lexicons_directory: the folder of lexicon files (tests may pass
        another one).
    :returns: e.g. lexicons/app/communitymap/event.json.
    :raises ValueError: when nsid is not a well-formed NSID, so no other
        file can ever be read through this function.
    """
    if not isinstance(nsid, str) or not _NSID_RE.match(nsid):
        raise ValueError(f"not a record type name (NSID): {nsid!r}")
    *folders, name = nsid.split(NSID_SEPARATOR)
    return lexicons_directory.joinpath(*folders, name + LEXICON_FILE_SUFFIX)


@cache
def load_lexicon(
    nsid: str, lexicons_directory: Path = LEXICONS_DIRECTORY
) -> dict[str, Any]:
    """
    Read a record type's lexicon, once per process.

    :param nsid: the record type, e.g. "app.communitymap.event".
    :param lexicons_directory: the folder of lexicon files.
    :returns: the parsed lexicon document. Treat it as read-only: it is
        cached and shared.
    :raises ValueError: when nsid is malformed, or the file's "id" is not
        nsid (a misplaced file).
    :raises OSError: when the file cannot be read.
    """
    with lexicon_path(nsid, lexicons_directory).open(encoding="utf-8") as file:
        lexicon = json.load(file)
    if lexicon.get("id") != nsid:
        raise ValueError(f"lexicon file for {nsid} has id {lexicon.get('id')}")
    return lexicon


def find_lexicon(
    nsid: str, lexicon_directories: tuple[Path, ...] = LEXICON_DIRECTORIES
) -> dict[str, Any]:
    """
    Read a lexicon from the first folder that has it: ours first, then the
    standard AT Protocol ones (e.g. com.atproto.repo.strongRef).

    :param nsid: the lexicon's NSID.
    :param lexicon_directories: the folders to look in, in order.
    :returns: the parsed lexicon document (cached and shared: read-only).
    :raises ValueError: when nsid is malformed or no folder has it.
    """
    for lexicons_directory in lexicon_directories:
        if lexicon_path(nsid, lexicons_directory).is_file():
            return load_lexicon(nsid, lexicons_directory)
    raise ValueError(f"no lexicon file for {nsid}")


def record_schema(lexicon: dict[str, Any]) -> dict[str, Any]:
    """
    Return the record object a lexicon defines (its defs.main.record).

    :param lexicon: a parsed lexicon document of a record type.
    :returns: the object schema with "required" and "properties".
    """
    return lexicon["defs"][MAIN_DEFINITION]["record"]


def parse_datetime(value: Any) -> datetime | None:
    """
    Parse an AT Protocol datetime string.

    The format is ISO 8601 with seconds and a timezone, e.g.
    "2026-12-01T18:00:00.000Z".

    :param value: the string to parse (untrusted).
    :returns: the datetime, or None if value is not valid (wrong type, wrong
        format, timezone "-00:00", or an impossible date such as February
        30).
    """
    if not isinstance(value, str):
        return None
    match = _DATETIME_RE.match(value)
    if not match or value.endswith(_UNKNOWN_TIMEZONE_SUFFIX):
        return None

    fraction = match.group(1)
    if fraction:
        digits = fraction[1 : _PYTHON_FRACTION_DIGITS + 1].ljust(
            _PYTHON_FRACTION_DIGITS, "0"
        )
        value = value.replace(fraction, "." + digits, 1)
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def utf8_length(text: str) -> int:
    """
    Measure text the way a lexicon's maxLength does for strings: in UTF-8
    bytes, so "é" counts 2 and an emoji 4.

    :param text: the text to measure.
    :returns: its length in UTF-8 bytes.
    """
    return len(text.encode("utf-8"))


def count_graphemes(text: str) -> int:
    """
    Count characters the way a person sees them.

    One emoji or one accented letter counts as 1, even when it is made of
    several Unicode code points. The \\X pattern matches one such character.

    :param text: the text to measure.
    :returns: the number of visible characters.
    """
    return len(_GRAPHEME_PATTERN.findall(text))


def truncate_text(text: str, max_graphemes: int) -> str:
    """
    Shorten text to at most max_graphemes visible characters.

    Cuts between characters as a person sees them, so an emoji or accented
    letter is never split.

    :param text: the text to shorten.
    :param max_graphemes: the most visible characters to keep.
    :returns: the text, shortened when needed.
    """
    return "".join(_GRAPHEME_PATTERN.findall(text)[:max_graphemes])
