/**
 * Building and checking app.communitymap.listener records.
 *
 * A listener says "when I post on Bluesky with this hashtag, show the post as an
 * announcement on my event". It follows lexicons/app/communitymap/listener.json, whose
 * hashtag limit is counted in UTF-8 bytes; the backend's twin is
 * backend/lexicon/listener.py. Both writers (accountWriter.js and devWriter.js) build
 * listener records here, and the compose form checks the hashtag here before saving.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/listenerRecord
 */
import {
  LISTENER_LIMITS,
  LISTENER_NSID,
  utf8ByteLength,
} from "../lexicon/listenerSchema.js";
import { normalizeTag } from "./tags.js";

/** Any whitespace; a hashtag may not contain it. */
const WHITESPACE = /\s/;

/** Messages shown next to the compose form's hashtag field. */
export const HASHTAG_MESSAGES = Object.freeze({
  tooLong: `Hashtag is too long (max ${LISTENER_LIMITS.hashtagMaxBytes} bytes).`,
  containsSpaces: "Hashtag cannot contain spaces.",
  onlyHashMarks: 'Hashtag needs text after the "#".',
});

/**
 * Whether the hashtag field was left empty (only whitespace counts as empty): an event
 * without a listener, which is allowed.
 * @param {unknown} tag - the hashtag as typed
 * @returns {boolean} - true when nothing but whitespace was typed
 */
const isHashtagLeftEmpty = (tag) => String(tag ?? "").trim() === "";

/**
 * Build an app.communitymap.listener record.
 * @param {string} subject - at:// URI of the event
 * @param {string} hashtag - with or without leading "#"; stored normalized
 * @param {string} [createdAt] - ISO datetime; defaults to now
 * @returns {object} - the listener record to save
 */
export function buildListenerRecord(
  subject,
  hashtag,
  createdAt = new Date().toISOString(),
) {
  return {
    $type: LISTENER_NSID,
    subject,
    hashtag: normalizeTag(hashtag),
    createdAt,
  };
}

/**
 * Validate a hashtag for a listener record ("" means none, which is valid). The tag is
 * measured as it will be saved (normalized), in UTF-8 bytes as the lexicon counts it.
 * A tag that is only "#" marks (e.g. "#") is refused: it normalizes to nothing, so the
 * backend (backend/lexicon/listener.py) would reject the saved listener and it would
 * silently never work.
 * @param {unknown} tag - the hashtag as typed
 * @returns {string|null} - an error message, or null when it is fine
 */
export function validateHashtag(tag) {
  if (isHashtagLeftEmpty(tag)) return null;
  const normalizedTag = normalizeTag(tag);
  if (!normalizedTag) return HASHTAG_MESSAGES.onlyHashMarks;
  if (utf8ByteLength(normalizedTag) > LISTENER_LIMITS.hashtagMaxBytes)
    return HASHTAG_MESSAGES.tooLong;
  if (WHITESPACE.test(normalizedTag)) return HASHTAG_MESSAGES.containsSpaces;
  return null;
}
