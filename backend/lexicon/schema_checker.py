"""
Check a value against a lexicon schema by walking the lexicon's JSON.

Background for newcomers: a lexicon (lexicons/app/communitymap/*.json)
describes each field with a small JSON object such as
{"type": "string", "maxLength": 1000, "maxGraphemes": 100}. Instead of one
hand-written check per field, check_value reads that object and applies
whatever rules it lists, so a limit changed in the JSON file takes effect
here with no Python change. Why no library does this is explained in
lexicon/common.py.

Supported, as the AT Protocol lexicon spec defines them:

- string: format, minLength and maxLength (in UTF-8 bytes), maxGraphemes
  (in characters as a person sees them).
- array: items, maxLength (number of items).
- object: required, properties. Fields the schema does not list are
  ignored, because lexicons may gain new optional fields later.
- ref: "#name" (a definition in the same lexicon) or an NSID such as
  "com.atproto.repo.strongRef" (another lexicon's main definition).

Only what our lexicons use is supported. ensure_schema_is_supported refuses
anything else (an integer, a union, an "enum" rule, ...) when a validator is
built, so a lexicon change the checker cannot enforce fails at startup
instead of being silently ignored.

The formats are exactly as strict as this backend has always been: an
at-uri only has to start with "at://" and a cid only has to be non-empty.
The app's own rules on what a URI must point at live in extra_rules.py.

Messages start with the field's path, e.g. "location.lat is required" or
"tags[3] must be at most 32 characters".
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .common import (
    DATETIME_EXAMPLE,
    MAIN_DEFINITION,
    count_graphemes,
    parse_datetime,
    utf8_length,
)

# Reads a lexicon document by its NSID (common.find_lexicon in the app).
type LexiconFinder = Callable[[str], dict[str, Any]]

# "#location" means the "location" definition of the current lexicon;
# "app.example.thing#part" means the "part" definition of another one.
REFERENCE_SEPARATOR = "#"
FIELD_PATH_SEPARATOR = "."
AT_URI_PREFIX = "at://"
# The smallest minLength that reads better as "must not be empty".
_NON_EMPTY_MIN_LENGTH = 1
_NOT_A_STRING_MESSAGE = "must be a string"

# The rules each supported type may carry. "description" is documentation.
_SUPPORTED_RULES: dict[str, frozenset[str]] = {
    "string": frozenset(
        {
            "type",
            "description",
            "format",
            "minLength",
            "maxLength",
            "maxGraphemes",
        }
    ),
    "array": frozenset({"type", "description", "items", "maxLength"}),
    "object": frozenset({"type", "description", "required", "properties"}),
    "ref": frozenset({"type", "description", "ref"}),
}
# The rules a type cannot do without.
_REQUIRED_RULES: dict[str, frozenset[str]] = {
    "array": frozenset({"items"}),
    "ref": frozenset({"ref"}),
}


class UnsupportedLexiconError(ValueError):
    """
    A lexicon uses a type, rule or format this checker cannot enforce, or
    references a definition that does not exist.
    """


@dataclass(frozen=True)
class SchemaScope:
    """
    The lexicon a schema belongs to, needed to follow its references.

    :ivar lexicon: the lexicon document holding the schema; "#name"
        references resolve inside it.
    :ivar find_lexicon: reads another lexicon by NSID, for references such
        as "com.atproto.repo.strongRef".
    """

    lexicon: dict[str, Any]
    find_lexicon: LexiconFinder


def _is_datetime(text: str) -> bool:
    """
    Tell whether text is an AT Protocol datetime.

    :param text: the string to check.
    :returns: True for e.g. "2026-12-01T18:00:00.000Z".
    """
    return parse_datetime(text) is not None


def _is_at_uri(text: str) -> bool:
    """
    Tell whether text looks like an AT URI (only its scheme is checked).

    :param text: the string to check.
    :returns: True when it starts with "at://".
    """
    return text.startswith(AT_URI_PREFIX)


def _is_cid(text: str) -> bool:
    """
    Tell whether text can be a CID (only emptiness is checked).

    :param text: the string to check.
    :returns: True when it is not empty.
    """
    return bool(text)


# Each supported string format: its check, and the message (after the
# field's path) when a value is not a string or fails the check.
_FORMATS: dict[str, tuple[Callable[[str], bool], str]] = {
    "datetime": (
        _is_datetime,
        f'must be a datetime with a timezone, e.g. "{DATETIME_EXAMPLE}"',
    ),
    "at-uri": (
        _is_at_uri,
        f'must be a string starting with "{AT_URI_PREFIX}"',
    ),
    "cid": (_is_cid, "must be a non-empty string"),
}


def join_field_path(parent_path: str, field_name: str) -> str:
    """
    Name a field inside another one, for error messages.

    :param parent_path: the outer field's path ("" at the record's top).
    :param field_name: the inner field's name.
    :returns: e.g. "location.lat", or "name" at the top.
    """
    if not parent_path:
        return field_name
    return f"{parent_path}{FIELD_PATH_SEPARATOR}{field_name}"


def resolve_reference(
    reference: str, scope: SchemaScope
) -> tuple[dict[str, Any], SchemaScope]:
    """
    Find the schema a "ref" points at.

    :param reference: e.g. "#location" or "com.atproto.repo.strongRef".
    :param scope: the lexicon the reference appears in.
    :returns: the schema, and the scope its own references resolve in.
    :raises UnsupportedLexiconError: when the definition does not exist.
    """
    nsid, _separator, definition_name = reference.partition(
        REFERENCE_SEPARATOR
    )
    lexicon = scope.find_lexicon(nsid) if nsid else scope.lexicon
    definition = lexicon.get("defs", {}).get(
        definition_name or MAIN_DEFINITION
    )
    if not isinstance(definition, dict):
        raise UnsupportedLexiconError(f"reference {reference!r} not found")
    return definition, SchemaScope(lexicon, scope.find_lexicon)


def _check_string_lengths(
    text: str, schema: dict[str, Any], field_path: str
) -> list[str]:
    """
    Check a string's size: minLength/maxLength in UTF-8 bytes and
    maxGraphemes in visible characters.

    :param text: the string.
    :param schema: the field's rules from the lexicon.
    :param field_path: the field's path, used in the messages.
    :returns: one message per broken rule (empty when it is fine).
    """
    min_bytes = schema.get("minLength")
    max_bytes = schema.get("maxLength")
    max_graphemes = schema.get("maxGraphemes")
    byte_length = utf8_length(text)

    problems = []
    if min_bytes is not None and byte_length < min_bytes:
        if min_bytes == _NON_EMPTY_MIN_LENGTH:
            problems.append(f"{field_path} must not be empty")
        else:
            problems.append(f"{field_path} must be at least {min_bytes} bytes")
    if max_bytes is not None and byte_length > max_bytes:
        problems.append(f"{field_path} must be at most {max_bytes} bytes")
    if max_graphemes is not None and count_graphemes(text) > max_graphemes:
        problems.append(
            f"{field_path} must be at most {max_graphemes} characters"
        )
    return problems


def _check_string(
    value: Any, schema: dict[str, Any], field_path: str, scope: SchemaScope
) -> list[str]:
    """
    Check a string field: its type, its size, then its format.

    A field with a format gets the format's message for a non-string, as
    that says more than "must be a string".

    :param value: the field's value (untrusted).
    :param schema: the field's rules from the lexicon.
    :param field_path: the field's path, used in the messages.
    :param scope: unused; every checker takes it so they share one shape.
    :returns: one message per broken rule (empty when it is fine).
    """
    string_format = _FORMATS.get(schema.get("format", ""))
    if not isinstance(value, str):
        wrong_type_message = (
            string_format[1] if string_format else _NOT_A_STRING_MESSAGE
        )
        return [f"{field_path} {wrong_type_message}"]
    problems = _check_string_lengths(value, schema, field_path)
    if string_format is not None:
        is_valid_format, format_message = string_format
        if not is_valid_format(value):
            problems.append(f"{field_path} {format_message}")
    return problems


def _check_array(
    value: Any, schema: dict[str, Any], field_path: str, scope: SchemaScope
) -> list[str]:
    """
    Check an array field: its type, how many items it has, and each item.

    :param value: the field's value (untrusted).
    :param schema: the field's rules from the lexicon.
    :param field_path: the field's path, used in the messages.
    :param scope: the lexicon the schema belongs to.
    :returns: one message per broken rule (empty when it is fine).
    """
    if not isinstance(value, list):
        return [f"{field_path} must be a list"]
    problems = []
    max_items = schema.get("maxLength")
    if max_items is not None and len(value) > max_items:
        problems.append(f"{field_path} must have at most {max_items} items")
    for index, item in enumerate(value):
        item_path = f"{field_path}[{index}]"
        problems += check_value(item, schema["items"], item_path, scope)
    return problems


def check_object_fields(
    value: dict[str, Any],
    schema: dict[str, Any],
    field_path: str,
    scope: SchemaScope,
) -> list[str]:
    """
    Check an object's fields: every required one is there, and every
    listed one that is there fits its rules. Unlisted fields are ignored.

    :param value: the object (untrusted contents).
    :param schema: the object's rules from the lexicon.
    :param field_path: the object's path ("" for a whole record).
    :param scope: the lexicon the schema belongs to.
    :returns: one message per broken rule, missing fields first.
    """
    problems = [
        f"{join_field_path(field_path, field_name)} is required"
        for field_name in schema.get("required", [])
        if field_name not in value
    ]
    for field_name, field_schema in schema.get("properties", {}).items():
        if field_name in value:
            problems += check_value(
                value[field_name],
                field_schema,
                join_field_path(field_path, field_name),
                scope,
            )
    return problems


def _check_object(
    value: Any, schema: dict[str, Any], field_path: str, scope: SchemaScope
) -> list[str]:
    """
    Check an object field: its type, then its fields.

    :param value: the field's value (untrusted).
    :param schema: the field's rules from the lexicon.
    :param field_path: the field's path, used in the messages.
    :param scope: the lexicon the schema belongs to.
    :returns: one message per broken rule (empty when it is fine).
    """
    if not isinstance(value, dict):
        required_fields = schema.get("required", [])
        if required_fields:
            listed_fields = " and ".join(required_fields)
            return [f"{field_path} must be an object with {listed_fields}"]
        return [f"{field_path} must be an object"]
    return check_object_fields(value, schema, field_path, scope)


def _check_reference(
    value: Any, schema: dict[str, Any], field_path: str, scope: SchemaScope
) -> list[str]:
    """
    Check a field whose rules are defined elsewhere (a "ref").

    :param value: the field's value (untrusted).
    :param schema: the field's {"type": "ref", "ref": ...} entry.
    :param field_path: the field's path, used in the messages.
    :param scope: the lexicon the reference appears in.
    :returns: one message per broken rule (empty when it is fine).
    """
    target_schema, target_scope = resolve_reference(schema["ref"], scope)
    return check_value(value, target_schema, field_path, target_scope)


type SchemaChecker = Callable[
    [Any, dict[str, Any], str, SchemaScope], list[str]
]

_CHECKERS_BY_TYPE: dict[str, SchemaChecker] = {
    "string": _check_string,
    "array": _check_array,
    "object": _check_object,
    "ref": _check_reference,
}


def check_value(
    value: Any, schema: dict[str, Any], field_path: str, scope: SchemaScope
) -> list[str]:
    """
    Check a value against its lexicon schema.

    :param value: the value (untrusted).
    :param schema: its rules from the lexicon, e.g. {"type": "string",
        "maxLength": 64}.
    :param field_path: its path in the record, used in the messages.
    :param scope: the lexicon the schema belongs to.
    :returns: one message per broken rule (empty when it is fine).
    :raises UnsupportedLexiconError: when the schema's type is unsupported
        (ensure_schema_is_supported catches this earlier).
    """
    checker = _CHECKERS_BY_TYPE.get(schema.get("type", ""))
    if checker is None:
        raise UnsupportedLexiconError(f"{field_path}: unsupported schema")
    return checker(value, schema, field_path, scope)


def _child_schemas(
    schema: dict[str, Any], scope: SchemaScope
) -> list[tuple[dict[str, Any], SchemaScope]]:
    """
    List the schemas nested directly inside a schema.

    :param schema: a schema whose type is supported.
    :param scope: the lexicon it belongs to.
    :returns: each nested schema with the scope it resolves in.
    """
    schema_type = schema["type"]
    if schema_type == "array":
        return [(schema["items"], scope)]
    if schema_type == "object":
        properties = schema.get("properties", {}).values()
        return [(child_schema, scope) for child_schema in properties]
    if schema_type == "ref":
        return [resolve_reference(schema["ref"], scope)]
    return []


def _ensure_rules_are_supported(schema: Any, location: str) -> None:
    """
    Refuse a schema whose type, rules or format the checker cannot enforce.

    :param schema: one schema from a lexicon file.
    :param location: where it is, for the error message.
    :raises UnsupportedLexiconError: naming what is unsupported.
    """
    if not isinstance(schema, dict):
        raise UnsupportedLexiconError(f"{location}: schema is not an object")
    supported_rules = _SUPPORTED_RULES.get(schema.get("type", ""))
    if supported_rules is None:
        raise UnsupportedLexiconError(
            f"{location}: unsupported type {schema.get('type')!r}"
        )
    unsupported_rules = sorted(set(schema) - supported_rules)
    if unsupported_rules:
        raise UnsupportedLexiconError(
            f"{location}: unsupported rules {unsupported_rules}"
        )
    missing_rules = sorted(
        _REQUIRED_RULES.get(schema["type"], set()) - set(schema)
    )
    if missing_rules:
        raise UnsupportedLexiconError(
            f"{location}: missing rules {missing_rules}"
        )
    if "format" in schema and schema["format"] not in _FORMATS:
        raise UnsupportedLexiconError(
            f"{location}: unsupported format {schema['format']!r}"
        )


def ensure_schema_is_supported(
    schema: Any, scope: SchemaScope, depth_remaining: int
) -> None:
    """
    Walk a schema and everything it references, refusing anything the
    checker cannot enforce (run once, when a validator is built).

    :param schema: the schema to walk, e.g. a record's object schema.
    :param scope: the lexicon it belongs to.
    :param depth_remaining: how many more nesting levels to allow; guards
        against a lexicon whose references loop forever.
    :raises UnsupportedLexiconError: naming the first unsupported part.
    """
    location = str(scope.lexicon.get("id"))
    if depth_remaining <= 0:
        raise UnsupportedLexiconError(f"{location}: schema nests too deeply")
    _ensure_rules_are_supported(schema, location)
    for child_schema, child_scope in _child_schemas(schema, scope):
        ensure_schema_is_supported(
            child_schema, child_scope, depth_remaining - 1
        )
