/**
 * Filter bar: search box with suggestions (views/searchField.js), group select, sort
 * order, tag chips, "Near me" toggle.
 * Stateless UI: it renders a FilterState and reports changes via onChange(patch).
 * @module views/filterBar
 */
import { createElementTree } from "../dom.js";
import {
  DEFAULT_SORT_ORDER,
  SORT_ORDERS,
  normalizeSortOrder,
  toggleTag,
} from "../events/eventQuery.js";
import { groupLabel } from "../events/searchChoice.js";
import { SEARCH_PLACEHOLDER, createSearchField } from "./searchField.js";

/** Sort select options, in display order. */
export const SORT_OPTIONS = Object.freeze([
  Object.freeze({ value: SORT_ORDERS.SOONEST, label: "Soonest" }),
  Object.freeze({ value: SORT_ORDERS.NEWEST, label: "Newest" }),
]);

/** Ids of the filter controls (their visually hidden labels point at them). */
export const FILTER_CONTROL_IDS = Object.freeze({
  search: "filter-search",
  group: "filter-group",
  sort: "filter-sort",
});

/** How long the search box waits after the last keystroke before searching. */
const DEFAULT_SEARCH_DEBOUNCE_MS = 300;

/** "Near me" button text, while idle and while the location is looked up. */
const NEAR_ME_LABEL = "Near me";
const NEAR_ME_BUSY_LABEL = "Locating…";

/**
 * @typedef {object} FilterBarControls
 * @property {ReturnType<typeof createSearchField>} search - the search box, its ✕
 *   button and its suggestions
 * @property {HTMLSelectElement} group - the group select
 * @property {HTMLSelectElement} sort - the sort order select
 * @property {HTMLButtonElement} nearMe - the "Near me" toggle
 * @property {HTMLUListElement} chips - the tag chip list
 */

/**
 * A label that only screen readers see.
 * @param {string} controlId - the id of the control it names
 * @param {string} text - the label text
 * @returns {HTMLLabelElement} - the label
 */
const hiddenLabel = (controlId, text) =>
  createElementTree(
    "label",
    { for: controlId, class: "visually-hidden" },
    text,
  );

/**
 * Sort order `<select>`; reports a change as onChange({sort}).
 * @param {(patch: {sort: string}) => void} onChange - called with the chosen order
 * @returns {HTMLSelectElement} - the select, with one option per SORT_OPTIONS entry
 */
function createSortSelect(onChange) {
  return createElementTree(
    "select",
    {
      id: FILTER_CONTROL_IDS.sort,
      name: "sort",
      onchange: (changeEvent) =>
        onChange({ sort: normalizeSortOrder(changeEvent.target.value) }),
    },
    SORT_OPTIONS.map((sortOption) =>
      createElementTree(
        "option",
        { value: sortOption.value },
        sortOption.label,
      ),
    ),
  );
}

/**
 * Create every control of the bar, wired to report changes.
 * @param {(patch: object) => void} onChange - receives each change
 * @param {{debounceMs: number, geoSupported: boolean, isNearMeOn: () => boolean}}
 *   settings - the search delay, whether "Near me" is offered, and its current state
 * @returns {FilterBarControls} - the controls
 */
function createControls(onChange, { debounceMs, geoSupported, isNearMeOn }) {
  return {
    search: createSearchField({
      inputId: FILTER_CONTROL_IDS.search,
      onChange,
      debounceMs,
    }),
    group: createElementTree("select", {
      id: FILTER_CONTROL_IDS.group,
      name: "group",
      onchange: (changeEvent) => onChange({ group: changeEvent.target.value }),
    }),
    sort: createSortSelect(onChange),
    nearMe: createElementTree(
      "button",
      {
        type: "button",
        class: "button button--gold",
        "aria-pressed": "false",
        hidden: !geoSupported,
        onclick: () => onChange({ nearMe: !isNearMeOn() }),
      },
      NEAR_ME_LABEL,
    ),
    chips: createElementTree("ul", {
      class: "chips",
      "aria-label": "Filter by tag",
    }),
  };
}

/**
 * Lay the controls out in the bar: group, search and "Near me" on the first row (on
 * phones the search box takes a full-width row of its own, see styles.css); tag chips
 * and sort order below.
 * @param {HTMLElement} root - the bar's element (its children are replaced)
 * @param {FilterBarControls} controls - from createControls
 * @returns {void}
 */
function layOutControls(root, { search, group, sort, nearMe, chips }) {
  root.replaceChildren(
    createElementTree(
      "div",
      { class: "filters__row" },
      hiddenLabel(FILTER_CONTROL_IDS.search, SEARCH_PLACEHOLDER),
      search.element,
      hiddenLabel(FILTER_CONTROL_IDS.group, "Group"),
      group,
      nearMe,
    ),
    createElementTree(
      "div",
      { class: "filters__extras" },
      chips,
      hiddenLabel(FILTER_CONTROL_IDS.sort, "Sort events"),
      sort,
    ),
  );
}

/**
 * Fill the group select. A selected group missing from the list is still offered.
 * @param {HTMLSelectElement} groupSelect - the group select
 * @param {{value: string, count: number, label?: string}[]} groups - /api/groups entries
 * @param {string} selected - the selected group, or "" for all
 * @returns {void} - nothing; the select is updated in place
 */
export function renderGroupOptions(groupSelect, groups, selected) {
  const groupFacets = Array.isArray(groups) ? groups : [];
  const options = [
    createElementTree("option", { value: "" }, "All groups"),
    ...groupFacets.map((groupFacet) =>
      createElementTree(
        "option",
        { value: groupFacet.value },
        `${groupLabel(groupFacet)} (${groupFacet.count})`,
      ),
    ),
  ];
  if (
    selected &&
    !groupFacets.some((groupFacet) => groupFacet.value === selected)
  )
    options.push(
      createElementTree(
        "option",
        { value: selected },
        groupLabel({ value: selected }),
      ),
    );
  groupSelect.replaceChildren(...options);
  groupSelect.value = selected || "";
}

/**
 * One toggle chip for a tag.
 * @param {string} tagValue - the tag
 * @param {boolean} isActive - whether the list is filtered by it
 * @param {() => void} onToggle - adds or removes it from the filter
 * @returns {HTMLLIElement} - the list item
 */
const renderTagChip = (tagValue, isActive, onToggle) =>
  createElementTree(
    "li",
    null,
    createElementTree(
      "button",
      {
        type: "button",
        class: "chip",
        "aria-pressed": String(isActive),
        dataset: { tag: tagValue },
        onclick: onToggle,
      },
      `#${tagValue}`,
    ),
  );

/**
 * Draw one toggle chip per tag (selected tags first), keeping keyboard focus.
 * @param {HTMLUListElement} chipList - the chip list
 * @param {{tags: {value: string, count: number}[], active: string[],
 *   onToggleTag: (tagValue: string) => void}} chipChoices - /api/tags entries, the
 *   selected tags, and what pressing a chip does
 * @returns {void} - nothing; the chip list is updated in place
 */
export function renderTagChips(chipList, { tags, active, onToggleTag }) {
  const focusedTag = document.activeElement?.dataset?.tag;
  const activeTags = Array.isArray(active) ? active : [];
  const tagFacets = Array.isArray(tags) ? tags : [];
  const tagValues = [
    ...new Set([...activeTags, ...tagFacets.map((tagFacet) => tagFacet.value)]),
  ];
  chipList.replaceChildren(
    ...tagValues.map((tagValue) =>
      renderTagChip(tagValue, activeTags.includes(tagValue), () =>
        onToggleTag(tagValue),
      ),
    ),
  );
  if (focusedTag)
    [...chipList.querySelectorAll("button")]
      .find((chipButton) => chipButton.dataset.tag === focusedTag)
      ?.focus();
}

/**
 * Show a filter state in the sort and "Near me" controls.
 * @param {FilterBarControls} controls - the bar's controls
 * @param {import('../events/eventQuery.js').FilterState} filterState - the filters
 * @param {boolean} nearMeBusy - whether the location is being looked up
 * @returns {void}
 */
function showFilterState(controls, filterState, nearMeBusy) {
  const { sort, nearMe } = controls;
  sort.value = normalizeSortOrder(filterState.sort);
  nearMe.setAttribute("aria-pressed", String(filterState.nearMe));
  nearMe.textContent = nearMeBusy ? NEAR_ME_BUSY_LABEL : NEAR_ME_LABEL;
}

/** The filters shown before the first render(): nothing filtered, soonest first. */
const INITIAL_FILTER_STATE = Object.freeze({
  tags: Object.freeze([]),
  group: "",
  searchText: "",
  searchChoice: null,
  nearMe: false,
  sort: DEFAULT_SORT_ORDER,
});

/**
 * The bar's controls, its change callback and the filter state it shows last.
 * @typedef {object} FilterBarContext
 * @property {FilterBarControls} controls - the bar's controls
 * @property {(patch: Partial<import('../events/eventQuery.js').FilterState>) => void}
 *   onChange - receives each change
 * @property {{filterState: import('../events/eventQuery.js').FilterState}} shown - the
 *   filter state drawn last (tag chips and "Near me" toggle from it)
 */

/**
 * Draw a filter state and the tag and group choices.
 * @param {FilterBarContext} filterBarContext - the bar
 * @param {import('../events/eventQuery.js').FilterState} filterState - the filters
 * @param {{tags?: {value: string, count: number}[],
 *   groups?: {value: string, count: number, label?: string}[], events?: object[],
 *   nearMeBusy?: boolean}} [choices] - the available tags and groups, the listed
 *   events (for search suggestions), and whether the location is being looked up
 * @returns {void} - nothing; the bar is updated in place
 */
function renderFilterBar(
  { controls, onChange, shown },
  filterState,
  { tags = [], groups = [], events = [], nearMeBusy = false } = {},
) {
  shown.filterState = filterState;
  controls.search.render({ filterState, events, groups });
  showFilterState(controls, filterState, nearMeBusy);
  renderGroupOptions(controls.group, groups, filterState.group);
  renderTagChips(controls.chips, {
    tags,
    active: filterState.tags,
    onToggleTag: (tagValue) =>
      onChange({ tags: toggleTag(shown.filterState.tags, tagValue) }),
  });
}

/**
 * Create the filter bar inside `root`.
 * @param {HTMLElement} root - the element the bar is drawn in (its children are replaced)
 * @param {{onChange: (patch: Partial<import('../events/eventQuery.js').FilterState>) => void,
 *   debounceMs?: number, geoSupported?: boolean}} options - onChange receives each
 *   change; debounceMs is the search box's typing delay; geoSupported shows "Near me"
 * @returns {{render(state: import('../events/eventQuery.js').FilterState,
 *   choices?: {tags?: {value: string, count: number}[],
 *   groups?: {value: string, count: number, label?: string}[], events?: object[],
 *   nearMeBusy?: boolean}): void}} - the bar; render draws a filter state, the
 *   available tags and groups, and search suggestions from the listed events
 */
export function createFilterBar(
  root,
  { onChange, debounceMs = DEFAULT_SEARCH_DEBOUNCE_MS, geoSupported = true },
) {
  const shown = { filterState: INITIAL_FILTER_STATE };
  const controls = createControls(onChange, {
    debounceMs,
    geoSupported,
    isNearMeOn: () => shown.filterState.nearMe,
  });
  layOutControls(root, controls);
  const filterBarContext = { controls, onChange, shown };
  return {
    render: (filterState, choices) =>
      renderFilterBar(filterBarContext, filterState, choices),
  };
}
