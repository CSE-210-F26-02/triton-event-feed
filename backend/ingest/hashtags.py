"""
Finds the hashtags in a Bluesky post.

A host can ask for their Bluesky posts with a given hashtag to be shown on
their event (a "listener" record). This module only answers "which
hashtags does this post contain?"; ingest/processor.py decides which events
the post belongs to.
"""

from __future__ import annotations

import re
from typing import Any

from models import HASHTAG_PREFIX

# The facet feature type Bluesky uses to mark a span of text as a hashtag.
TAG_FACET = "app.bsky.richtext.facet#tag"
# "#word" not preceded by a word character or another "#".
_HASHTAG = re.compile(r"(?<![\w#])#([^\s#]+)")
# Punctuation that ends a sentence, not a hashtag ("see #tacos." -> tacos).
_TRAILING_PUNCTUATION = ".,;:!?)]}\"'"


def extract_hashtags(post: dict[str, Any]) -> set[str]:
    """
    Every hashtag in a Bluesky post, lower-cased and without the "#".

    Bluesky can mark a hashtag in two ways: as "#word" in the plain text, and
    as a "facet" (a note saying "characters 10-15 of the text are the tag
    'word'"). Both are read, so a tag is found either way.

    :param post: the post record's JSON content.
    :returns: the hashtags found.
    """
    text = post.get("text")
    tags = set()
    if isinstance(text, str):
        tags = {
            match.rstrip(_TRAILING_PUNCTUATION).lower()
            for match in _HASHTAG.findall(text)
        }
    tags |= _facet_tags(post.get("facets") or [])
    tags.discard("")
    return tags


def _facet_tags(facets: Any) -> set[str]:
    """
    Lower-cased tags from a post's tag facets.

    A facet marks a span of a post's text as a link, a mention or a tag; only
    the tag features (TAG_FACET) are read.

    :param facets: the post's "facets" value (untrusted; may be malformed).
    :returns: The tags found, without a leading "#".
    """
    tags: set[str] = set()
    if not isinstance(facets, list):
        return tags
    for facet in facets:
        features = facet.get("features", []) if isinstance(facet, dict) else []
        for feature in features if isinstance(features, list) else []:
            if isinstance(feature, dict) and feature.get("$type") == TAG_FACET:
                tag = feature.get("tag")
                if isinstance(tag, str):
                    tags.add(tag.lstrip(HASHTAG_PREFIX).lower())
    return tags
