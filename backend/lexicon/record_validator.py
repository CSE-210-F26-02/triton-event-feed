"""
Validate a whole record: its $type, its lexicon, then the app's extra rules.

Background for newcomers: every record type (event, listener,
subscription) is checked the same way, so this module does it once and
the per-type modules only say which lexicon and extra rules apply:

1. The record must be an object whose "$type" is the lexicon's NSID.
2. schema_checker.py applies every rule in the lexicon file.
3. Only if all of that passed, the type's extra rules (extra_rules.py) run,
   so they can rely on the record's shape.

Every problem found in a step is reported, each starting with its field.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from .common import InvalidRecord, find_lexicon, record_schema
from .schema_checker import (
    LexiconFinder,
    SchemaScope,
    check_object_fields,
    ensure_schema_is_supported,
)

# A rule the lexicon cannot express: takes a record, returns its problems.
ExtraRule = Callable[[dict[str, Any]], list[str]]
ModelType = TypeVar("ModelType", bound=BaseModel)

TYPE_FIELD = "$type"
RECORD_NOT_AN_OBJECT = "record must be an object"
# A whole record's fields have no path prefix ("name", not "record.name").
RECORD_FIELD_PATH = ""
# Deeper nesting than this in a lexicon is treated as a reference loop.
MAX_SCHEMA_DEPTH = 32


@dataclass(frozen=True)
class RecordValidator:
    """
    Checks records of one type against its lexicon and extra rules.

    :ivar lexicon: the record type's lexicon document.
    :ivar extra_rules: the rules the lexicon cannot express, run in order.
    :ivar lexicon_finder: reads referenced lexicons by NSID.
    """

    lexicon: dict[str, Any]
    extra_rules: tuple[ExtraRule, ...] = ()
    lexicon_finder: LexiconFinder = field(default=find_lexicon)

    def __post_init__(self) -> None:
        """
        Refuse, at startup, a lexicon the checker cannot fully enforce.

        :raises UnsupportedLexiconError: naming what is unsupported.
        """
        ensure_schema_is_supported(
            record_schema(self.lexicon), self._scope(), MAX_SCHEMA_DEPTH
        )

    def _scope(self) -> SchemaScope:
        """
        Build the scope the record's schema resolves references in.

        :returns: the scope of this validator's lexicon.
        """
        return SchemaScope(self.lexicon, self.lexicon_finder)

    def validate(self, record: Any) -> list[str]:
        """
        Check a record.

        :param record: the record (untrusted), e.g. parsed JSON from a PDS.
        :returns: one readable message per broken rule, each starting with
            its field; empty when the record is valid.
        """
        if not isinstance(record, dict):
            return [RECORD_NOT_AN_OBJECT]
        nsid = self.lexicon["id"]
        problems = []
        if record.get(TYPE_FIELD) != nsid:
            problems.append(f'{TYPE_FIELD} must be "{nsid}"')
        problems += check_object_fields(
            record,
            record_schema(self.lexicon),
            RECORD_FIELD_PATH,
            self._scope(),
        )
        if problems:
            return problems
        return [
            problem for rule in self.extra_rules for problem in rule(record)
        ]

    def parse(
        self,
        record: Any,
        model_class: type[ModelType],
        error_class: type[InvalidRecord],
    ) -> ModelType:
        """
        Check a record and return it as its typed model.

        :param record: the record (untrusted).
        :param model_class: the pydantic model to build, e.g. EventRecord.
        :param error_class: the InvalidRecord subclass to raise.
        :returns: the record as a model_class instance.
        :raises InvalidRecord: an error_class listing every broken rule.
        """
        problems = self.validate(record)
        if problems:
            raise error_class(problems)
        try:
            return model_class.model_validate(record)
        except ValidationError as error:  # a shape validate let through
            raise error_class([str(error)]) from error
