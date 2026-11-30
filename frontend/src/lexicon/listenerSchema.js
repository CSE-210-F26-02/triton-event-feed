/**
 * What the app needs to know about app.communitymap.listener records without
 * validating them: their record type (NSID) and their size limit.
 *
 * A listener record is a host saying "when I post on Bluesky with #hashtag, attach
 * the post to my event". Its limit is read from lexicons/app/communitymap/listener.json
 * itself, so it can never drift from the schema. The backend reads the same file
 * (backend/lexicon/listener.py), and both run fixtures/listener/.
 *
 * Kept apart from the validator for the same reason as eventSchema.js: modules that
 * only build listener records must not pull @atproto/lexicon into the first download.
 * @module lexicon/listenerSchema
 */
import listenerLexicon from "../../../lexicons/app/communitymap/listener.json";

/** The record type of a listener (its NSID). */
export const LISTENER_NSID = listenerLexicon.id;

/** The listener lexicon document (lexicons/app/communitymap/listener.json). */
export { listenerLexicon };

const listenerProps = listenerLexicon.defs.main.record.properties;

/**
 * Size limits read from the lexicon. A lexicon's string maxLength is measured in
 * UTF-8 bytes (not characters): 64 ASCII letters fit, but only 32 "é".
 */
export const LISTENER_LIMITS = Object.freeze({
  hashtagMaxBytes: listenerProps.hashtag.maxLength,
});

/** Encodes text as UTF-8; shared because creating one per call is wasteful. */
const UTF8_ENCODER = new TextEncoder();

/**
 * Length of text in UTF-8 bytes, which is what a lexicon's maxLength measures.
 * @param {string} text - the text to measure
 * @returns {number} - its size in bytes
 */
export const utf8ByteLength = (text) =>
  UTF8_ENCODER.encode(String(text ?? "")).length;
