/**
 * Filter bar: debounced text search, group select, sort order, tag chips, "Near me" toggle.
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
import { debounce } from "../util.js";

/** Sort select options, in display order. */
export const SORT_OPTIONS = Object.freeze([
  Object.freeze({ value: SORT_ORDERS.SOONEST, label: "Soonest" }),
  Object.freeze({ value: SORT_ORDERS.NEWEST, label: "Newest" }),
]);

/**
 * Sort order `<select>`; reports a change as onChange({sort}).
 * @param {(patch: {sort: string}) => void} onChange - called with the chosen order
 * @returns {HTMLSelectElement} - the select, with one option per SORT_OPTIONS entry
 */
function createSortSelect(onChange) {
  return createElementTree(
    "select",
    {
      id: "f-sort",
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

/** Separator before an AT URI's last part, its record key. */
const URI_PATH_SEPARATOR = "/";

/**
 * The name shown for a group: the label /api/groups gives, else the last part of the
 * group record's address (its record key, the label until group records exist, #17).
 * @param {{value: string, label?: string}} groupFacet - one /api/groups entry
 * @returns {string} - the name to show
 */
const groupLabel = (groupFacet) =>
  groupFacet.label || groupFacet.value.split(URI_PATH_SEPARATOR).pop();

/**
 * Create the filter bar inside `root`.
 * @param {HTMLElement} root - the element the bar is drawn in (its children are replaced)
 * @param {{onChange: (patch: Partial<import('../events/eventQuery.js').FilterState>) => void,
 *   debounceMs?: number, geoSupported?: boolean}} opts - onChange receives each change;
 *   debounceMs is the search box's typing delay; geoSupported shows "Near me"
 * @returns {{render(state: import('../events/eventQuery.js').FilterState,
 *   options: {tags: {value: string, count: number}[], groups: {value: string, count: number, label?: string}[],
 *   nearMeBusy?: boolean}): void}} - the bar; render draws a filter state and the
 *   available tags and groups
 */
export function createFilterBar(
  root,
  { onChange, debounceMs = 300, geoSupported = true },
) {
  let state = {
    tags: [],
    group: "",
    searchText: "",
    nearMe: false,
    sort: DEFAULT_SORT_ORDER,
  };
  const emitQ = debounce((searchText) => onChange({ searchText }), debounceMs);

  const search = createElementTree("input", {
    type: "search",
    id: "f-q",
    name: "q",
    autocomplete: "off",
    placeholder: "Search events",
    oninput: (inputEvent) => emitQ(inputEvent.target.value),
  });
  const group = createElementTree("select", {
    id: "f-group",
    name: "group",
    onchange: (changeEvent) => onChange({ group: changeEvent.target.value }),
  });
  const sort = createSortSelect(onChange);
  const nearMe = createElementTree(
    "button",
    {
      type: "button",
      class: "btn btn--gold",
      "aria-pressed": "false",
      hidden: !geoSupported,
      onclick: () => onChange({ nearMe: !state.nearMe }),
    },
    "Near me",
  );
  const chips = createElementTree("ul", {
    class: "chips",
    "aria-label": "Filter by tag",
  });

  root.replaceChildren(
    createElementTree(
      "div",
      { class: "filters__row" },
      createElementTree(
        "label",
        { for: "f-group", class: "visually-hidden" },
        "Group",
      ),
      group,
      createElementTree(
        "label",
        { for: "f-q", class: "visually-hidden" },
        "Search events",
      ),
      search,
      nearMe,
    ),
    createElementTree(
      "div",
      { class: "filters__extras" },
      chips,
      createElementTree(
        "label",
        { for: "f-sort", class: "visually-hidden" },
        "Sort events",
      ),
      sort,
    ),
  );

  /**
   * Draw a filter state and the tag and group choices.
   * @param {import('../events/eventQuery.js').FilterState} filterState - the filters to show
   * @param {{tags?: {value: string, count: number}[],
   *   groups?: {value: string, count: number, label?: string}[],
   *   nearMeBusy?: boolean}} [choices] - the available tags and groups, and whether
   *   the location is being looked up
   * @returns {void} - nothing; the bar is updated in place
   */
  function render(
    filterState,
    { tags = [], groups = [], nearMeBusy = false } = {},
  ) {
    state = filterState;
    if (
      document.activeElement !== search &&
      search.value !== filterState.searchText
    )
      search.value = filterState.searchText;
    renderGroups(groups, filterState.group);
    sort.value = normalizeSortOrder(filterState.sort);
    nearMe.setAttribute("aria-pressed", String(filterState.nearMe));
    nearMe.textContent = nearMeBusy ? "Locating…" : "Near me";
    renderChips(tags, filterState.tags);
  }

  /**
   * Fill the group select. A selected group missing from the list is still offered.
   * @param {{value: string, count: number, label?: string}[]} groups - /api/groups entries
   * @param {string} selected - the selected group, or "" for all
   * @returns {void} - nothing; the select is updated in place
   */
  function renderGroups(groups, selected) {
    const options = [
      createElementTree("option", { value: "" }, "All groups"),
      ...groups.map((groupFacet) =>
        createElementTree(
          "option",
          { value: groupFacet.value },
          `${groupLabel(groupFacet)} (${groupFacet.count})`,
        ),
      ),
    ];
    if (selected && !groups.some((groupFacet) => groupFacet.value === selected))
      options.push(
        createElementTree(
          "option",
          { value: selected },
          groupLabel({ value: selected }),
        ),
      );
    group.replaceChildren(...options);
    group.value = selected || "";
  }

  /**
   * Draw one toggle chip per tag (selected tags first), keeping keyboard focus.
   * @param {{value: string, count: number}[]} tags - /api/tags entries
   * @param {string[]} active - the selected tags
   * @returns {void} - nothing; the chip list is updated in place
   */
  function renderChips(tags, active) {
    const focused = document.activeElement?.dataset?.tag;
    const values = [
      ...new Set([...active, ...tags.map((tagFacet) => tagFacet.value)]),
    ];
    chips.replaceChildren(
      ...values.map((tagValue) =>
        createElementTree(
          "li",
          null,
          createElementTree(
            "button",
            {
              type: "button",
              class: "chip",
              "aria-pressed": String(active.includes(tagValue)),
              dataset: { tag: tagValue },
              onclick: () =>
                onChange({ tags: toggleTag(state.tags, tagValue) }),
            },
            `#${tagValue}`,
          ),
        ),
      ),
    );
    if (focused)
      [...chips.querySelectorAll("button")]
        .find((chipButton) => chipButton.dataset.tag === focused)
        ?.focus();
  }

  return { render };
}
