/**
 * The group an event belongs to (#17), as shown on its card and in its detail pane: the
 * group's name as a link-like button that opens the group's page, or plain text where
 * the group page cannot be opened from.
 * @module views/group/groupLink
 */
import { createElementTree } from "../../dom.js";

/** Classes of the button that opens a group's page. */
const GROUP_LINK_CLASS = "linklike group-link";

/**
 * @typedef {object} GroupLinkOptions
 * @property {(groupUri: string) => void} [onOpenGroup] - opens the group's page; left
 *   out, the group's name is plain text
 * @property {string} [focusKey] - the button's data-focus-key, for lists that are
 *   redrawn as a whole (views/focusKeys.js)
 */

/**
 * The group's name, as a button that opens its page when that is possible.
 * @param {import('../../lexicon/eventView.js').DisplayGroup} group - the event's group
 * @param {GroupLinkOptions} [options] - what opening the group does
 * @returns {HTMLElement|string} - the button, or the name as text
 */
export function renderGroupLabel(group, { onOpenGroup, focusKey } = {}) {
  if (typeof onOpenGroup !== "function") return group.label;
  return createElementTree(
    "button",
    {
      type: "button",
      class: GROUP_LINK_CLASS,
      dataset: focusKey ? { focusKey } : null,
      onclick: () => onOpenGroup(group.uri),
    },
    group.label,
  );
}
