/**
 * What the app needs to know about app.communitymap.group records: their record type
 * (NSID). An event's optional `group` field is a strongRef (AT URI + CID) to one of
 * these records.
 *
 * STUB(#17): the group lexicon is not defined yet, so unlike eventSchema.js and
 * listenerSchema.js this value cannot be read from a file in lexicons/. It is the same
 * value as GROUP_NSID in backend/atproto_ids.py; once the lexicon exists, read it from
 * lexicons/app/communitymap/group.json instead.
 * @module lexicon/groupSchema
 */

/** The record type of a group (its NSID). */
export const GROUP_NSID = "app.communitymap.group";
