/**
 * What every module needs to know about app.communitymap.group records (#17): their
 * record type (NSID). An event's optional `group` field is a strongRef (AT URI + CID)
 * to one of these records, and the router, the writers and the indexer stand-ins all
 * need the NSID.
 *
 * It is written out here, like SUBSCRIPTION_NSID in subscriptionSchema.js, instead of
 * being read from lexicons/app/communitymap/group.json, so the modules of the page's
 * first download do not carry the whole lexicon document. A test
 * (tests/validateGroup.test.js) pins it to the document's id. The group's size limits,
 * which only the "New group" form needs, are in groupLimits.js.
 * @module lexicon/groupSchema
 */

/** The record type of a group (its NSID). */
export const GROUP_NSID = "app.communitymap.group";
