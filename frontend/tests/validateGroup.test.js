// @vitest-environment node
// (Reads fixtures from disk via import.meta.url, which must be a file: URL; see
// validateEvent.test.js.)
/**
 * Group records (#17): the schema values read from the lexicon (lexicon/groupSchema.js),
 * and every shared fixture in fixtures/group/ (repo root) run through validateGroup. The
 * backend's Python tests (backend/tests/test_group_lexicon.py) run the same files, so
 * both validators must agree on what a valid group is.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GROUP_LIMITS, groupLexicon } from "../src/lexicon/groupLimits.js";
import { GROUP_NSID } from "../src/lexicon/groupSchema.js";
import { validateGroup } from "../src/lexicon/validateGroup.js";

const FIXTURES_DIRECTORY = fileURLToPath(
  new URL("../../fixtures/group/", import.meta.url),
);

/**
 * Read every .json fixture in fixtures/group/<folder>/.
 * @param {string} folder - "valid" or "invalid"
 * @returns {Array<[string, object]>} - [file name, fixture] pairs, sorted by name
 */
function loadFixtures(folder) {
  const fixtureFolder = join(FIXTURES_DIRECTORY, folder);
  return readdirSync(fixtureFolder)
    .filter((fileName) => fileName.endsWith(".json"))
    .sort()
    .map((fileName) => [
      fileName,
      JSON.parse(readFileSync(join(fixtureFolder, fileName), "utf8")),
    ]);
}

const validFixtures = loadFixtures("valid");
const invalidFixtures = loadFixtures("invalid");

/**
 * A valid group record with some fields replaced.
 * @param {object} [overrides] - the fields to replace
 * @returns {object} - the record
 */
const groupRecord = (overrides = {}) => ({
  $type: GROUP_NSID,
  name: "UCSD Hiking Club",
  description: "Weekly hikes around San Diego.",
  createdAt: "2026-11-26T18:00:00.000Z",
  ...overrides,
});

describe("group schema", () => {
  it("writes out the lexicon's NSID and reads the grapheme limits from it", () => {
    const { properties } = groupLexicon.defs.main.record;
    expect(GROUP_NSID).toBe(groupLexicon.id);
    expect(GROUP_LIMITS).toEqual({
      nameMaxGraphemes: properties.name.maxGraphemes,
      descriptionMaxGraphemes: properties.description.maxGraphemes,
    });
    expect(Object.isFrozen(GROUP_LIMITS)).toBe(true);
  });
});

describe("validateGroup: valid fixtures", () => {
  it("found some fixtures", () => {
    expect(validFixtures.length).toBeGreaterThan(0);
  });

  it.each(validFixtures)("%s", (_fileName, fixture) => {
    expect(validateGroup(fixture.record)).toEqual({ ok: true });
  });
});

describe("validateGroup: invalid fixtures", () => {
  it("found some fixtures", () => {
    expect(invalidFixtures.length).toBeGreaterThan(0);
  });

  it.each(invalidFixtures)("%s", (_fileName, fixture) => {
    const result = validateGroup(fixture.record);
    expect(result.ok).toBe(false);
    const messages = result.errors.map((issue) => issue.message);
    expect(
      messages.some((message) =>
        message.includes(fixture.expectedErrorContains),
      ),
      `expected an error containing "${fixture.expectedErrorContains}", got: ${JSON.stringify(messages)}`,
    ).toBe(true);
  });
});

describe("validateGroup: edge cases", () => {
  it.each([null, undefined, "UCSD Hiking Club", 42])(
    "refuses %s, which is not a record",
    (notARecord) => {
      expect(validateGroup(notARecord).ok).toBe(false);
    },
  );

  it("refuses a record of another type", () => {
    expect(validateGroup(groupRecord({ $type: "app.example.other" })).ok).toBe(
      false,
    );
  });

  it.each(["", " ", "\t\n "])("refuses the blank name %j", (name) => {
    const result = validateGroup(groupRecord({ name }));
    expect(result.ok).toBe(false);
    expect(result.errors.some((issue) => issue.path === "name")).toBe(true);
  });

  it("reports a blank name with the backend's wording", () => {
    expect(validateGroup(groupRecord({ name: "   " }))).toEqual({
      ok: false,
      errors: [{ path: "name", message: "name must contain more than spaces" }],
    });
  });

  it("counts the name in characters, not bytes", () => {
    expect(validateGroup(groupRecord({ name: "é".repeat(100) }))).toEqual({
      ok: true,
    });
    expect(validateGroup(groupRecord({ name: "é".repeat(101) })).ok).toBe(
      false,
    );
  });
});
