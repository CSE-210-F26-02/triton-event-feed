import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FILTER_CONTROL_IDS,
  createFilterBar,
  renderGroupOptions,
  renderTagChips,
} from "../src/views/filterBar.js";

afterEach(() => document.body.replaceChildren());

/** A filter state with nothing filtered. */
const UNFILTERED = Object.freeze({
  tags: [],
  group: "",
  searchText: "",
  nearMe: false,
  sort: "soonest",
});

/** A group record's address, whose record key is its fallback label. */
const GROUP_URI = "at://did:plc:abc/app.communitymap.group/triton-eats";

describe("FILTER_CONTROL_IDS", () => {
  it("names the search, group and sort controls", () => {
    expect(FILTER_CONTROL_IDS).toEqual({
      search: "filter-search",
      group: "filter-group",
      sort: "filter-sort",
    });
  });
});

describe("renderGroupOptions", () => {
  it("offers All groups plus each group with its count, labelled or by record key", () => {
    const groupSelect = document.createElement("select");
    renderGroupOptions(
      groupSelect,
      [
        { value: GROUP_URI, count: 3 },
        { value: "at://x/app.communitymap.group/b", count: 1, label: "Bees" },
      ],
      GROUP_URI,
    );
    expect([...groupSelect.options].map((option) => option.text)).toEqual([
      "All groups",
      "triton-eats (3)",
      "Bees (1)",
    ]);
    expect(groupSelect.value).toBe(GROUP_URI);
  });

  it("still offers a selected group missing from the list, and survives no list", () => {
    const groupSelect = document.createElement("select");
    renderGroupOptions(groupSelect, undefined, GROUP_URI);
    expect([...groupSelect.options].map((option) => option.text)).toEqual([
      "All groups",
      "triton-eats",
    ]);
    expect(groupSelect.value).toBe(GROUP_URI);
    renderGroupOptions(groupSelect, [], "");
    expect(groupSelect.value).toBe("");
  });
});

describe("renderTagChips", () => {
  it("puts selected tags first, marks them pressed and reports a toggle", () => {
    const chipList = document.createElement("ul");
    const onToggleTag = vi.fn();
    renderTagChips(chipList, {
      tags: [{ value: "food", count: 2 }],
      active: ["music"],
      onToggleTag,
    });
    const chips = [...chipList.querySelectorAll("button")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["#music", "#food"]);
    expect(chips[0].getAttribute("aria-pressed")).toBe("true");
    chips[1].click();
    expect(onToggleTag).toHaveBeenCalledWith("food");
  });

  it("keeps keyboard focus on the same tag after redrawing", () => {
    const chipList = document.createElement("ul");
    document.body.append(chipList);
    const choices = {
      tags: [{ value: "food", count: 2 }],
      active: [],
      onToggleTag: vi.fn(),
    };
    renderTagChips(chipList, choices);
    chipList.querySelector("button").focus();
    renderTagChips(chipList, choices);
    expect(document.activeElement.dataset.tag).toBe("food");
  });

  it("survives missing tag lists", () => {
    const chipList = document.createElement("ul");
    renderTagChips(chipList, { onToggleTag: vi.fn() });
    expect(chipList.children).toHaveLength(0);
  });
});

describe("createFilterBar", () => {
  it("draws a state with no choices given, and toggles Near me from it", () => {
    const root = document.createElement("div");
    const onChange = vi.fn();
    const filterBar = createFilterBar(root, { onChange });
    filterBar.render({ ...UNFILTERED, nearMe: true });
    const nearMe = root.querySelector(".button--gold");
    expect(nearMe.getAttribute("aria-pressed")).toBe("true");
    nearMe.click();
    expect(onChange).toHaveBeenCalledWith({ nearMe: false });
  });

  it("toggles a chip against the latest drawn tags", () => {
    const root = document.createElement("div");
    const onChange = vi.fn();
    const filterBar = createFilterBar(root, { onChange });
    filterBar.render(
      { ...UNFILTERED, tags: ["food"] },
      { tags: [{ value: "food", count: 1 }] },
    );
    root.querySelector("[data-tag=food]").click();
    expect(onChange).toHaveBeenCalledWith({ tags: [] });
  });

  it("leaves the search box alone while the user types in it", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const filterBar = createFilterBar(root, { onChange: vi.fn() });
    const search = root.querySelector(`#${FILTER_CONTROL_IDS.search}`);
    search.focus();
    search.value = "tac";
    filterBar.render({ ...UNFILTERED, searchText: "old" });
    expect(search.value).toBe("tac");
    search.blur();
    filterBar.render({ ...UNFILTERED, searchText: "old" });
    expect(search.value).toBe("old");
  });

  it("hides Near me when location is not supported", () => {
    const root = document.createElement("div");
    createFilterBar(root, { onChange: vi.fn(), geoSupported: false });
    expect(root.querySelector(".button--gold").hidden).toBe(true);
  });
});
