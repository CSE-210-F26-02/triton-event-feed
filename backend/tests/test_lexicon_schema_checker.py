"""
Tests for the schema-driven lexicon checker (lexicon/schema_checker.py).

Each test builds a small lexicon in memory, so nothing here depends on the
real lexicon files; the fixture tests cover those.
"""

import pytest

from lexicon.schema_checker import (
    SchemaScope,
    UnsupportedLexiconError,
    check_value,
    ensure_schema_is_supported,
    join_field_path,
    resolve_reference,
)

DEPTH_LIMIT = 8
POINT_SCHEMA = {
    "type": "object",
    "required": ["x", "y"],
    "properties": {
        "x": {"type": "string", "maxLength": 4},
        "y": {"type": "string"},
    },
}
OTHER_LEXICON = {
    "lexicon": 1,
    "id": "app.example.other",
    "defs": {"main": POINT_SCHEMA, "label": {"type": "string"}},
}
EXAMPLE_LEXICON = {
    "lexicon": 1,
    "id": "app.example.thing",
    "defs": {"point": POINT_SCHEMA},
}


def find_example_lexicon(nsid):
    """
    Stand in for common.find_lexicon, knowing only OTHER_LEXICON.

    :param nsid: the lexicon wanted.
    :returns: OTHER_LEXICON when asked for it.
    :raises ValueError: for any other NSID.
    """
    if nsid == OTHER_LEXICON["id"]:
        return OTHER_LEXICON
    raise ValueError(f"no lexicon file for {nsid}")


SCOPE = SchemaScope(EXAMPLE_LEXICON, find_example_lexicon)


def check(value, schema, field_path="field"):
    """
    Run check_value in the example scope.

    :param value: the value to check.
    :param schema: its schema.
    :param field_path: its path, used in the messages.
    :returns: the problems found.
    """
    return check_value(value, schema, field_path, SCOPE)


def test_join_field_path_names_nested_fields():
    assert join_field_path("", "name") == "name"
    assert join_field_path("location", "lat") == "location.lat"


def test_string_measures_bytes_and_characters_separately():
    rules = {"type": "string", "maxLength": 4, "maxGraphemes": 3}
    assert check("abc", rules, "name") == []
    assert check("éé", rules, "name") == []
    assert check("ééé", rules, "name") == ["name must be at most 4 bytes"]
    graphemes_only = {"type": "string", "maxGraphemes": 3}
    assert check("abcd", graphemes_only, "name") == [
        "name must be at most 3 characters"
    ]
    assert check(7, rules, "name") == ["name must be a string"]


def test_string_reports_every_broken_size_rule():
    rules = {"type": "string", "maxLength": 2, "maxGraphemes": 1}
    assert check("abc", rules, "tag") == [
        "tag must be at most 2 bytes",
        "tag must be at most 1 characters",
    ]


def test_string_minimum_length_messages():
    assert check("", {"type": "string", "minLength": 1}, "name") == [
        "name must not be empty"
    ]
    assert check("é", {"type": "string", "minLength": 3}, "code") == [
        "code must be at least 3 bytes"
    ]
    assert check("abc", {"type": "string", "minLength": 3}, "code") == []


def test_datetime_format_names_the_field():
    rules = {"type": "string", "format": "datetime"}
    expected = [
        "createdAt must be a datetime with a timezone, "
        'e.g. "2026-12-01T18:00:00.000Z"'
    ]
    assert check("tomorrow", rules, "createdAt") == expected
    assert check(None, rules, "createdAt") == expected
    assert check("2026-12-01T18:00:00Z", rules, "createdAt") == []


@pytest.mark.parametrize(
    ("value", "is_valid"),
    [("at://anything", True), ("https://x", False), ("", False), (5, False)],
)
def test_at_uri_format_only_checks_the_scheme(value, is_valid):
    problems = check(value, {"type": "string", "format": "at-uri"}, "uri")
    expected = (
        [] if is_valid else ['uri must be a string starting with "at://"']
    )
    assert problems == expected


@pytest.mark.parametrize(
    ("value", "is_valid"), [("bafy", True), ("", False), (None, False)]
)
def test_cid_format_only_checks_emptiness(value, is_valid):
    problems = check(value, {"type": "string", "format": "cid"}, "cid")
    expected = [] if is_valid else ["cid must be a non-empty string"]
    assert problems == expected


def test_array_checks_its_type_size_and_each_item():
    rules = {
        "type": "array",
        "maxLength": 2,
        "items": {"type": "string", "minLength": 1},
    }
    assert check(["a", "b"], rules, "tags") == []
    assert check("a", rules, "tags") == ["tags must be a list"]
    assert check(["a", "", "c"], rules, "tags") == [
        "tags must have at most 2 items",
        "tags[1] must not be empty",
    ]


def test_object_reports_missing_fields_then_broken_ones():
    assert check({"x": "toolong", "extra": 1}, POINT_SCHEMA, "point") == [
        "point.y is required",
        "point.x must be at most 4 bytes",
    ]


def test_object_type_message_lists_required_fields():
    assert check("here", POINT_SCHEMA, "point") == [
        "point must be an object with x and y"
    ]
    assert check([], {"type": "object"}, "extra") == [
        "extra must be an object"
    ]


def test_local_reference_uses_the_same_lexicon():
    rules = {"type": "ref", "ref": "#point"}
    assert check({"x": "1", "y": "2"}, rules, "point") == []
    assert check({"x": "1"}, rules, "point") == ["point.y is required"]


def test_reference_to_another_lexicon_uses_its_main_or_named_definition():
    main_rules = {"type": "ref", "ref": "app.example.other"}
    assert check(None, main_rules, "group") == [
        "group must be an object with x and y"
    ]
    label_rules = {"type": "ref", "ref": "app.example.other#label"}
    assert check(3, label_rules, "label") == ["label must be a string"]


def test_resolve_reference_switches_scope_to_the_target_lexicon():
    schema, scope = resolve_reference("app.example.other", SCOPE)
    assert schema is POINT_SCHEMA
    assert scope.lexicon is OTHER_LEXICON


@pytest.mark.parametrize("reference", ["#missing", "app.example.other#nope"])
def test_resolve_reference_refuses_missing_definitions(reference):
    with pytest.raises(UnsupportedLexiconError, match="not found"):
        resolve_reference(reference, SCOPE)


def test_check_value_refuses_an_unsupported_type():
    with pytest.raises(UnsupportedLexiconError):
        check(1, {"type": "integer"})


def test_supported_schemas_pass_the_startup_check():
    schema = {
        "type": "object",
        "properties": {
            "point": {"type": "ref", "ref": "#point"},
            "other": {"type": "ref", "ref": "app.example.other"},
            "tags": {"type": "array", "items": {"type": "string"}},
            "when": {"type": "string", "format": "datetime"},
        },
    }
    ensure_schema_is_supported(schema, SCOPE, DEPTH_LIMIT)


@pytest.mark.parametrize(
    ("schema", "reason"),
    [
        ("not a schema", "not an object"),
        ({"type": "integer"}, "unsupported type"),
        ({"type": "union", "refs": []}, "unsupported type"),
        ({"type": "string", "enum": ["a"]}, "unsupported rules"),
        ({"type": "string", "format": "handle"}, "unsupported format"),
        ({"type": "array"}, "missing rules"),
        ({"type": "ref", "ref": "#missing"}, "not found"),
        (
            {"type": "object", "properties": {"n": {"type": "integer"}}},
            "unsupported type",
        ),
    ],
)
def test_startup_check_refuses_what_cannot_be_enforced(schema, reason):
    with pytest.raises(UnsupportedLexiconError, match=reason):
        ensure_schema_is_supported(schema, SCOPE, DEPTH_LIMIT)


def test_startup_check_refuses_a_reference_loop():
    looping_lexicon = {
        "id": "app.example.loop",
        "defs": {"node": {"type": "ref", "ref": "#node"}},
    }
    scope = SchemaScope(looping_lexicon, find_example_lexicon)
    with pytest.raises(UnsupportedLexiconError, match="too deeply"):
        ensure_schema_is_supported(
            {"type": "ref", "ref": "#node"}, scope, DEPTH_LIMIT
        )
