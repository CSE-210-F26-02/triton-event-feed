/**
 * Filter bar: debounced text search, group select, tag chips, "Near me" toggle.
 * Stateless UI: it renders a FilterState and reports changes via onChange(patch).
 * @module views/filterBar
 */
import { h } from "../dom.js";
import { toggleTag } from "../filters.js";
import { debounce } from "../util.js";

function suggestionsFor(query, events, groups, currentGroup) {
  const matches = (value) => value?.toLowerCase().includes(query);
  const matchingEvents = events.filter(
    (event) =>
      matches(event.name) ||
      matches(event.group) ||
      matches(event.location?.name),
  );
  const clubs = new Set(
    groups
      .map(({ value }) => value)
      .filter((name) => !currentGroup || name === currentGroup),
  );
  const places = new Map();
  for (const event of matchingEvents) {
    if (event.group) clubs.add(event.group);
    const place = event.location?.name;
    if (matches(place)) places.set(place.toLowerCase(), place);
  }
  return [
    ...matchingEvents.slice(0, 4).map((event) => ({
      type: "event",
      value: event.uri,
      label: event.name,
      context: [event.group, event.location?.name].filter(Boolean),
    })),
    ...[...clubs]
      .filter(matches)
      .slice(0, 3)
      .map((name) => ({
        type: "club",
        value: name,
        label: name,
        context: ["Club"],
      })),
    ...[...places].slice(0, 3).map(([value, label]) => ({
      type: "place",
      value,
      label,
      context: ["Place"],
    })),
  ];
}

/**
 * @param {HTMLElement} root
 * @param {{onChange: (patch: Partial<import('../filters.js').FilterState>) => void,
 *   debounceMs?: number, geoSupported?: boolean}} opts
 * @returns {{render(state: import('../filters.js').FilterState,
 *   options: {tags: {value: string, count: number}[], groups: {value: string, count: number}[],
 *   events?: object[], nearMeBusy?: boolean}): void}}
 */
export function createFilterBar(
  root,
  { onChange, debounceMs = 300, geoSupported = true },
) {
  let state = { tags: [], group: "", q: "", nearMe: false, sort: "soonest" };
  const emitSearch = (q) =>
    onChange(state.searchChoice ? { q, searchChoice: null } : { q });
  const emitQ = debounce(emitSearch, debounceMs);
  let matchingEvents = [];
  let facets = [];
  let choices = [];
  let activeChoice = -1;
  let showSuggestions = false;

  const search = h("input", {
    type: "search",
    id: "f-q",
    name: "q",
    autocomplete: "off",
    placeholder: "Search events, clubs, or places",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-controls": "search-suggestions",
    "aria-expanded": "false",
    onfocus: () => {
      showSuggestions = !state.searchChoice;
      renderSuggestions();
    },
    onblur: closeSuggestions,
    oninput: () => {
      clearSearch.hidden = !search.value;
      showSuggestions = true;
      activeChoice = -1;
      renderSuggestions();
      emitQ(search.value);
    },
    onkeydown: (event) => {
      if (event.key === "Escape" && !suggestions.hidden) {
        event.preventDefault();
        closeSuggestions();
      } else if (event.key === "Enter" && activeChoice >= 0) {
        event.preventDefault();
        selectChoice(choices[activeChoice]);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        showSuggestions = true;
        renderSuggestions();
        if (!choices.length) return;
        event.preventDefault();
        const offset = event.key === "ArrowDown" ? 1 : -1;
        activeChoice =
          activeChoice === -1 && offset === -1
            ? choices.length - 1
            : (activeChoice + offset + choices.length) % choices.length;
        updateActiveChoice();
      }
    },
  });
  const suggestions = h("ul", {
    id: "search-suggestions",
    class: "search-field__suggestions",
    role: "listbox",
    "aria-label": "Search suggestions",
    hidden: true,
  });
  const clearSearch = h(
    "button",
    {
      type: "button",
      class: "search-field__clear",
      "aria-label": "Clear search",
      hidden: true,
      onclick: () => {
        emitQ.cancel();
        search.value = "";
        search.focus({ preventScroll: true });
        closeSuggestions();
        clearSearch.hidden = true;
        if (state.q || state.searchChoice) emitSearch("");
      },
    },
    "✕",
  );
  const searchField = h(
    "div",
    { class: "search-field" },
    search,
    clearSearch,
    suggestions,
  );
  const group = h("select", {
    id: "f-group",
    name: "group",
    onchange: (e) => onChange({ group: e.target.value }),
  });
  const sort = h(
    "select",
    {
      id: "f-sort",
      name: "sort",
      onchange: (e) => onChange({ sort: e.target.value }),
    },
    h("option", { value: "soonest" }, "Soonest"),
    h("option", { value: "newest" }, "Newest"),
  );
  const nearMe = h(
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
  const chips = h("ul", { class: "chips", "aria-label": "Filter by tag" });

  root.replaceChildren(
    h(
      "div",
      { class: "filters__row" },
      h("label", { for: "f-q", class: "visually-hidden" }, search.placeholder),
      searchField,
      h("label", { for: "f-group", class: "visually-hidden" }, "Group"),
      group,
      nearMe,
    ),
    h(
      "div",
      { class: "filters__extras" },
      chips,
      h("label", { for: "f-sort", class: "visually-hidden" }, "Sort events"),
      sort,
    ),
  );

  function render(
    next,
    { tags = [], groups = [], events = [], nearMeBusy = false } = {},
  ) {
    state = next;
    matchingEvents = events;
    facets = groups;
    if (
      !searchField.contains(document.activeElement) &&
      search.value !== next.q
    )
      search.value = next.q;
    clearSearch.hidden = !search.value;
    renderSuggestions();
    renderGroups(groups, next.group);
    sort.value = next.sort || "soonest";
    nearMe.setAttribute("aria-pressed", String(next.nearMe));
    nearMe.textContent = nearMeBusy ? "Locating…" : "Near me";
    renderChips(tags, next.tags);
  }

  function closeSuggestions() {
    showSuggestions = false;
    renderSuggestions();
  }

  function selectChoice({ type, value, label }) {
    emitQ.cancel();
    search.value = label;
    closeSuggestions();
    onChange({ q: label, searchChoice: { type, value, label } });
  }

  function updateActiveChoice() {
    for (const [index, option] of [...suggestions.children].entries()) {
      option.setAttribute("aria-selected", String(index === activeChoice));
    }
    const option = suggestions.children[activeChoice];
    if (option) {
      search.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    } else {
      search.removeAttribute("aria-activedescendant");
    }
  }

  function renderSuggestions() {
    const query = search.value.trim().toLowerCase();
    const next =
      showSuggestions && query
        ? suggestionsFor(query, matchingEvents, facets, state.group)
        : [];
    if (
      next.length === choices.length &&
      next.every(
        (choice, i) => JSON.stringify(choice) === JSON.stringify(choices[i]),
      )
    )
      return;
    choices = next;
    activeChoice = -1;
    suggestions.replaceChildren(
      ...choices.map((choice, index) =>
        h(
          "li",
          {
            id: `search-suggestion-${index}`,
            class: "search-field__option",
            role: "option",
            onmousedown: (event) => event.preventDefault(),
            onclick: () => selectChoice(choice),
          },
          h("strong", null, choice.label),
          ...choice.context.map((text) => h("span", null, text)),
        ),
      ),
    );
    suggestions.hidden = !choices.length;
    search.setAttribute("aria-expanded", String(!suggestions.hidden));
    updateActiveChoice();
  }

  function renderGroups(groups, selected) {
    const opts = [
      h("option", { value: "" }, "All groups"),
      ...groups.map((g) =>
        h("option", { value: g.value }, `${g.value} (${g.count})`),
      ),
    ];
    if (selected && !groups.some((g) => g.value === selected))
      opts.push(h("option", { value: selected }, selected));
    group.replaceChildren(...opts);
    group.value = selected || "";
  }

  function renderChips(tags, active) {
    const focused = document.activeElement?.dataset?.tag;
    const values = [...new Set([...active, ...tags.map((t) => t.value)])];
    chips.replaceChildren(
      ...values.map((v) =>
        h(
          "li",
          null,
          h(
            "button",
            {
              type: "button",
              class: "chip",
              "aria-pressed": String(active.includes(v)),
              dataset: { tag: v },
              onclick: () => onChange({ tags: toggleTag(state.tags, v) }),
            },
            `#${v}`,
          ),
        ),
      ),
    );
    if (focused)
      [...chips.querySelectorAll("button")]
        .find((b) => b.dataset.tag === focused)
        ?.focus();
  }

  return { render };
}
