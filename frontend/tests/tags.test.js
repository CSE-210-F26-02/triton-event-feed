/**
 * src/records/tags.js: how tags and hashtags are normalized before they are stored and
 * compared (the backend's twin is normalize_tag in backend/models.py).
 */
import { describe, expect, it } from "vitest";
import { normalizeTag, parseTags } from "../src/records/tags.js";

describe("normalizeTag", () => {
  it.each([
    ["food", "food"],
    ["#Food", "food"],
    ["  #FreeFood ", "freefood"],
    ["##double", "double"],
    ["#", ""],
    ["", ""],
    [null, ""],
    [undefined, ""],
    [42, "42"],
  ])("normalizes %j to %j", (typed, stored) => {
    expect(normalizeTag(typed)).toBe(stored);
  });

  it("keeps a # that is not at the start", () => {
    expect(normalizeTag("c#")).toBe("c#");
  });
});

describe("parseTags", () => {
  it("normalizes tags like the backend", () => {
    expect(parseTags(" #Food, music ,food,, ")).toEqual(["food", "music"]);
  });

  it("dedupes in first-seen order", () => {
    expect(parseTags("#Food, FOOD, music")).toEqual(["food", "music"]);
    expect(parseTags("b, a, B")).toEqual(["b", "a"]);
  });

  it("accepts a list as well as comma-separated text", () => {
    expect(parseTags(["#Study", " quiet ", "", null])).toEqual([
      "study",
      "quiet",
    ]);
  });

  it.each([undefined, null, "", ",, ,", []])(
    "returns no tags for %j",
    (input) => {
      expect(parseTags(input)).toEqual([]);
    },
  );
});
