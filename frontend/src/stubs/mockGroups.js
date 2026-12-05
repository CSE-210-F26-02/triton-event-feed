/**
 * TEST INFRASTRUCTURE (permanent): the group side of the `?mock` AppView
 * (stubs/mockApi.js), answering like the backend's group routes (backend/api/groups.py)
 * and its group names on events (backend/api/events.py).
 *
 * A group (#17) is a named collection of events, such as a campus club. The sample
 * groups come from MOCK_GROUP_DEFINITIONS (stubs/mockEventDefinitions.js); groups
 * created in `?mock` mode are added by the fake indexer (stubs/mockIndexer.js), so the
 * functions here take the current groups and events as arguments.
 * @module stubs/mockGroups
 */
import { GROUP_NSID } from "../lexicon/groupSchema.js";
import { buildAtUri } from "../records/recordIdentifiers.js";
import { MOCK_GROUP_DEFINITIONS } from "./mockEventDefinitions.js";
import { MOCK_RECORD_CID } from "./stubConstants.js";

/**
 * @typedef {import('./mockEventDefinitions.js').MockGroupDefinition} MockGroupDefinition
 */

/**
 * @typedef {object} MockGroupContext
 * @property {string} demoDid - the demo account's DID (owner of groups marked
 *   ownedByDemoAccount)
 * @property {string} createdAt - when every sample group was created and indexed (ISO)
 */

/**
 * The account that created a mock group.
 * @param {MockGroupDefinition} definition - one MOCK_GROUP_DEFINITIONS entry
 * @param {string} demoDid - the demo account's DID
 * @returns {string} - the owner's DID
 */
const mockGroupOwnerDid = (definition, demoDid) =>
  definition.ownedByDemoAccount ? demoDid : definition.ownerDid;

/**
 * Build a com.atproto.repo.strongRef to a mock group record (an event's `group`).
 * @param {string} groupRecordKey - the record key of a MOCK_GROUP_DEFINITIONS entry
 * @param {string} demoDid - the demo account's DID
 * @returns {{uri: string, cid: string}|null} - the link to the group record, or null
 *   when no mock group has this key
 */
export function mockGroupReference(groupRecordKey, demoDid) {
  const definition = MOCK_GROUP_DEFINITIONS.find(
    (candidate) => candidate.recordKey === groupRecordKey,
  );
  if (!definition) return null;
  return {
    uri: buildAtUri(
      mockGroupOwnerDid(definition, demoDid),
      GROUP_NSID,
      definition.recordKey,
    ),
    cid: MOCK_RECORD_CID,
  };
}

/**
 * Build one mock group view, shaped like the backend's GroupView without its event
 * count (groupViewWithEventCount adds that).
 * @param {MockGroupDefinition} definition - one MOCK_GROUP_DEFINITIONS entry
 * @param {MockGroupContext} context - the demo account's DID and the creation time
 * @returns {object} - the group view
 */
export function buildMockGroup(definition, { demoDid, createdAt }) {
  const ownerDid = mockGroupOwnerDid(definition, demoDid);
  return {
    uri: buildAtUri(ownerDid, GROUP_NSID, definition.recordKey),
    cid: MOCK_RECORD_CID,
    authorDid: ownerDid,
    authorHandle: definition.ownerHandle,
    name: definition.name,
    description: definition.description,
    createdAt,
    indexedAt: createdAt,
    updatedAt: createdAt,
  };
}

/**
 * The sample groups (see MOCK_GROUP_DEFINITIONS).
 * @param {MockGroupContext} context - the demo account's DID and the creation time
 * @returns {object[]} - the mock group views
 */
export const mockGroups = (context) =>
  MOCK_GROUP_DEFINITIONS.map((definition) =>
    buildMockGroup(definition, context),
  );

/**
 * Add each event's group name, like the backend's event views: the name of the
 * indexed group the event links to, else null.
 * @param {object[]} events - the EventViews
 * @param {object[]} groups - the indexed group views
 * @returns {object[]} - the events, each with `groupName`
 */
export function withGroupNames(events, groups) {
  const namesByUri = new Map(groups.map((group) => [group.uri, group.name]));
  return events.map((event) => ({
    ...event,
    groupName: namesByUri.get(event.group?.uri) ?? null,
  }));
}

/**
 * A group view with how many of the listed events belong to it. Unlike the backend,
 * the demo counts its ended event too (see stubs/mockApi.js).
 * @param {object} group - a group view
 * @param {object[]} events - the EventViews
 * @returns {object} - the group view with `eventCount`
 */
export const groupViewWithEventCount = (group, events) => ({
  ...group,
  eventCount: events.filter((event) => event.group?.uri === group.uri).length,
});

/**
 * Order groups like the backend's list_group_records: by name, then by URI.
 * @param {object} firstGroup - a group view
 * @param {object} secondGroup - another group view
 * @returns {number} - negative when firstGroup comes first
 */
const byNameThenUri = (firstGroup, secondGroup) =>
  firstGroup.name.localeCompare(secondGroup.name) ||
  firstGroup.uri.localeCompare(secondGroup.uri);

/**
 * GET /api/groups/records: every group, or only one account's, with event counts.
 * @param {object[]} groups - the indexed group views
 * @param {object[]} events - the EventViews
 * @param {string|null} authorDid - ?author=, or null/"" for every account
 * @returns {object[]} - the group views, ordered by name
 */
export function listGroupRecordViews(groups, events, authorDid) {
  return groups
    .filter((group) => !authorDid || group.authorDid === authorDid)
    .sort(byNameThenUri)
    .map((group) => groupViewWithEventCount(group, events));
}

/**
 * GET /api/group: one group by its AT URI, with its event count.
 * @param {object[]} groups - the indexed group views
 * @param {object[]} events - the EventViews
 * @param {string|null} groupUri - ?uri=
 * @returns {object|null} - the group view, or null when no group has this URI
 */
export function findGroupView(groups, events, groupUri) {
  const group = groups.find((candidate) => candidate.uri === groupUri);
  return group ? groupViewWithEventCount(group, events) : null;
}
