/**
 * Building and checking group records (src/records/groupRecord.js): the record the
 * "New group" form saves, and the messages shown next to its fields.
 */
import { describe, expect, it } from "vitest";
import { GROUP_LIMITS } from "../src/lexicon/groupLimits.js";
import { GROUP_NSID } from "../src/lexicon/groupSchema.js";
import { validateGroup } from "../src/lexicon/validateGroup.js";
import {
  GROUP_FORM_MESSAGES,
  buildGroupRecord,
  validateGroupForm,
} from "../src/records/groupRecord.js";

const CREATED_AT = "2026-11-26T18:00:00.000Z";

describe("buildGroupRecord", () => {
  it("builds a trimmed record the lexicon accepts", () => {
    const record = buildGroupRecord(
      { name: "  UCSD Hiking Club ", description: " Weekly hikes.\n" },
      CREATED_AT,
    );
    expect(record).toEqual({
      $type: GROUP_NSID,
      name: "UCSD Hiking Club",
      description: "Weekly hikes.",
      createdAt: CREATED_AT,
    });
    expect(validateGroup(record)).toEqual({ ok: true });
  });

  it("leaves out an empty description", () => {
    expect(
      buildGroupRecord({ name: "Hikers", description: "   " }, CREATED_AT),
    ).not.toHaveProperty("description");
  });

  it("treats missing or non-string values as empty", () => {
    expect(buildGroupRecord(null, CREATED_AT)).toEqual({
      $type: GROUP_NSID,
      name: "",
      createdAt: CREATED_AT,
    });
    expect(buildGroupRecord({ name: 42 }, CREATED_AT).name).toBe("");
  });

  it("stamps the current time by default", () => {
    const before = Date.now();
    const { createdAt } = buildGroupRecord({ name: "Hikers" });
    expect(Date.parse(createdAt)).toBeGreaterThanOrEqual(before);
  });
});

describe("validateGroupForm", () => {
  it("accepts a name alone, or with a description", () => {
    expect(validateGroupForm({ name: "Hikers", description: "" })).toEqual({});
    expect(
      validateGroupForm({ name: "Hikers", description: "Trails" }),
    ).toEqual({});
  });

  it.each([undefined, null, "", "   "])("requires a name (%j)", (name) => {
    expect(validateGroupForm({ name })).toEqual({
      name: GROUP_FORM_MESSAGES.nameRequired,
    });
  });

  it("measures the trimmed name in characters", () => {
    const longestName = "é".repeat(GROUP_LIMITS.nameMaxGraphemes);
    expect(validateGroupForm({ name: ` ${longestName} ` })).toEqual({});
    expect(validateGroupForm({ name: `${longestName}x` })).toEqual({
      name: GROUP_FORM_MESSAGES.nameTooLong,
    });
  });

  it("limits the description", () => {
    const description = "a".repeat(GROUP_LIMITS.descriptionMaxGraphemes + 1);
    expect(validateGroupForm({ name: "Hikers", description })).toEqual({
      description: GROUP_FORM_MESSAGES.descriptionTooLong,
    });
  });

  it("names the limits in its messages", () => {
    expect(GROUP_FORM_MESSAGES.nameTooLong).toContain(
      String(GROUP_LIMITS.nameMaxGraphemes),
    );
    expect(GROUP_FORM_MESSAGES.descriptionTooLong).toContain(
      String(GROUP_LIMITS.descriptionMaxGraphemes),
    );
  });
});
