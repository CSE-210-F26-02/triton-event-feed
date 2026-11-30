// @vitest-environment node
// (Reads fixtures from disk via import.meta.url, which must be a file: URL.)
/**
 * Listener records: the hashtag limit read from the lexicon, tag normalization, and
 * agreement with the backend on the shared fixtures in fixtures/listener/ (repo root),
 * which backend/tests/test_listener_lexicon.py runs too.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  LISTENER_LIMITS,
  LISTENER_NSID,
  listenerLexicon,
  utf8ByteLength,
} from "../src/lexicon/listenerSchema.js";
import {
  buildListenerRecord,
  normalizeTag,
  parseTags,
  validateHashtag,
} from "../src/records.js";

const FIXTURES_DIRECTORY = fileURLToPath(
  new URL("../../fixtures/listener/", import.meta.url),
);
const EVENT_URI = "at://did:plc:host/app.communitymap.event/3kevent";

/**
 * Read every .json fixture in fixtures/listener/<folder>/.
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
/** Invalid fixtures about the hashtag's text, which validateHashtag checks. */
const invalidHashtagFixtures = loadFixtures("invalid").filter(
  ([, fixture]) =>
    fixture.expectedErrorContains === "hashtag" &&
    typeof fixture.record.hashtag === "string",
);

describe("listener schema", () => {
  it("reads the NSID and the byte limit from the lexicon file", () => {
    expect(LISTENER_NSID).toBe("app.communitymap.listener");
    expect(LISTENER_LIMITS.hashtagMaxBytes).toBe(
      listenerLexicon.defs.main.record.properties.hashtag.maxLength,
    );
  });

  it("measures text in UTF-8 bytes", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("🌮")).toBe(4);
    expect(utf8ByteLength(undefined)).toBe(0);
  });
});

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
  ])("normalizes %j to %j", (typed, stored) => {
    expect(normalizeTag(typed)).toBe(stored);
  });

  it("is what parseTags and buildListenerRecord store", () => {
    expect(parseTags("#Food, FOOD, music")).toEqual(["food", "music"]);
    expect(buildListenerRecord(EVENT_URI, " #TacoNight").hashtag).toBe(
      "taconight",
    );
  });
});

describe("validateHashtag", () => {
  it("treats an empty hashtag as no listener", () => {
    expect(validateHashtag("")).toBeNull();
    expect(validateHashtag("#")).toBeNull();
  });

  it("counts bytes, not characters", () => {
    const overLimit = "é".repeat(LISTENER_LIMITS.hashtagMaxBytes / 2 + 1);
    expect(overLimit.length).toBeLessThan(LISTENER_LIMITS.hashtagMaxBytes);
    expect(validateHashtag(overLimit)).toMatch(/too long/);
  });

  it("measures the hashtag as it will be saved", () => {
    const atLimit = "a".repeat(LISTENER_LIMITS.hashtagMaxBytes);
    expect(validateHashtag(`#${atLimit}`)).toBeNull();
  });

  it("refuses spaces inside a hashtag", () => {
    expect(validateHashtag("taco night")).toMatch(/spaces/);
  });

  it.each(validFixtures)(
    "accepts the valid fixture %s",
    (fixtureName, fixture) => {
      expect(validateHashtag(fixture.record.hashtag)).toBeNull();
    },
  );

  it.each(invalidHashtagFixtures)(
    "refuses the invalid fixture %s",
    (fixtureName, fixture) => {
      expect(validateHashtag(fixture.record.hashtag)).not.toBeNull();
    },
  );

  it("found the shared fixtures", () => {
    expect(validFixtures.length).toBeGreaterThan(0);
    expect(invalidHashtagFixtures.length).toBeGreaterThan(0);
  });
});

describe("buildListenerRecord", () => {
  it("builds a record of the listener type with the given time", () => {
    expect(
      buildListenerRecord(EVENT_URI, "#Tacos", "2026-11-26T18:00:00.000Z"),
    ).toEqual({
      $type: LISTENER_NSID,
      subject: EVENT_URI,
      hashtag: "tacos",
      createdAt: "2026-11-26T18:00:00.000Z",
    });
  });
});
