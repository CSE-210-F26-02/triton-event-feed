"""
Validator for app.communitymap.group records.

A group record is a named collection of events, such as a campus club or an
event series (#17). Like every AT Protocol record it lives in its creator's
own account (their PDS), whose server does not know our schema, so it can
arrive with any content. Its schema ("lexicon") lives in
lexicons/app/communitymap/group.json; schema_checker.py applies its rules,
read from that file, and extra_rules.py adds the one it cannot express: the
name is not blank. An event joins a group by pointing its `group` field (a
strongRef) at the group record. (Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md)

The frontend has its own validator (frontend/src/lexicon/validateGroup.js).
Both are tested against the same example records in fixtures/group/, which
keeps them in agreement.

Example:
    >>> from lexicon import validate_group
    >>> validate_group({"$type": "app.communitymap.group"})
    ['name is required', 'createdAt is required']
"""

from typing import Any

from atproto_ids import GROUP_NSID
from models import GroupRecord

from .common import InvalidRecord, load_lexicon
from .extra_rules import check_group_name_is_not_blank
from .record_validator import RecordValidator

LEXICON = load_lexicon(GROUP_NSID)

GROUP_VALIDATOR = RecordValidator(LEXICON, (check_group_name_is_not_blank,))


class InvalidGroupRecord(InvalidRecord):
    """
    A group record that breaks the lexicon.

    :ivar problems: one readable message per broken rule.
    """


def validate_group(record: Any) -> list[str]:
    """
    Check an app.communitymap.group record.

    Fields that aren't in the lexicon are ignored, because the lexicon
    evolution rules let future versions add new optional fields.

    :param record: the group as a dict (untrusted), e.g. read from its
        creator's account server (their PDS).
    :returns: A list of error messages; empty means the record is valid.
        Each message starts with the field it is about.
    """
    return GROUP_VALIDATOR.validate(record)


def parse_group(record: Any) -> GroupRecord:
    """
    Check a group record against the lexicon and return its typed model
    (with its name and description trimmed).

    :param record: the record's JSON (untrusted), e.g. from a creator's PDS.
    :returns: the record as a GroupRecord.
    :raises InvalidGroupRecord: listing every broken rule.
    """
    return GROUP_VALIDATOR.parse(record, GroupRecord, InvalidGroupRecord)
