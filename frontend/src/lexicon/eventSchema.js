/**
 * What the app needs to know about the app.communitymap.event schema without
 * validating anything: its record type (NSID), its size limits, and how the lexicon
 * counts characters.
 *
 * These live apart from the validator (validateEvent.js) on purpose. The validator
 * needs @atproto/lexicon and zod (about 90 KB), which only the compose form and the
 * detail view's record check use, so those load it on demand. Modules that only need
 * a constant (the router, the list, the record builders) import this file instead,
 * and the page's first download stays small.
 *
 * The limits are read from lexicons/app/communitymap/event.json itself, so they can
 * never drift from the schema (docs/projects/triton-event-feed/ADR/Event-Lexicon.md).
 * @module lexicon/eventSchema
 */
import eventLexicon from "../../../lexicons/app/communitymap/event.json";

/** The record type of an event (its NSID). */
export const EVENT_NSID = "app.communitymap.event";

/** The event lexicon document (lexicons/app/communitymap/event.json). */
export { eventLexicon };

const eventProps = eventLexicon.defs.main.record.properties;
const locationProps = eventLexicon.defs.location.properties;

/** Splits text into characters as a person sees them (built into every browser). */
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

/**
 * Count characters the way the lexicon's maxGraphemes does: one emoji or one
 * accented letter is 1, even when it is several Unicode code points.
 * @param {string} text - the text to measure
 * @returns {number} - how many visible characters it has
 */
export const countGraphemes = (text) =>
  [...GRAPHEME_SEGMENTER.segment(String(text ?? ""))].length;

/**
 * Size limits read from the lexicon, for character counters in the
 * create-event form (#6). "Graphemes" are characters as a person sees them
 * (one emoji = 1). Because they're read from the JSON, they can't go stale.
 */
export const EVENT_LIMITS = Object.freeze({
  nameMaxGraphemes: eventProps.name.maxGraphemes,
  descriptionMaxGraphemes: eventProps.description.maxGraphemes,
  tagsMaxCount: eventProps.tags.maxLength,
  tagMaxGraphemes: eventProps.tags.items.maxGraphemes,
  locationNameMaxGraphemes: locationProps.name.maxGraphemes,
  addressMaxGraphemes: locationProps.address.maxGraphemes,
});
