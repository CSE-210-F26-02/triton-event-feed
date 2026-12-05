import { afterEach, describe, expect, it, vi } from "vitest";
import fullFixture from "../../fixtures/event/valid/full.json";
import missingLatFixture from "../../fixtures/event/invalid/missing-lat.json";
import {
  checkEventRecord,
  findEventIssuesOnDemand,
  warnInvalidRecord,
} from "../src/views/detail/eventRecordCheck.js";
import { lexiconEventView, sampleEvent } from "./helpers.js";

afterEach(() => vi.restoreAllMocks());

describe("findEventIssuesOnDemand", () => {
  it("loads the lexicon check and finds nothing wrong with a valid record", async () => {
    expect(
      await findEventIssuesOnDemand(lexiconEventView(fullFixture.record)),
    ).toEqual([]);
  });

  it("reports what is wrong with an invalid record", async () => {
    const issues = await findEventIssuesOnDemand(
      lexiconEventView(missingLatFixture.record),
    );
    expect(issues.length).toBeGreaterThan(0);
  });
});

describe("warnInvalidRecord", () => {
  it("logs the URI and the issues for developers", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const issues = [{ path: "location.lat", message: "required" }];
    warnInvalidRecord("at://x", issues);
    expect(warn).toHaveBeenCalledWith(
      "Event at://x does not match the lexicon:",
      issues,
    );
  });
});

describe("checkEventRecord", () => {
  const event = sampleEvent();

  it("reports a record's issues and returns them", async () => {
    const issues = [{ path: "name", message: "too long" }];
    const onInvalidRecord = vi.fn();
    const result = await checkEventRecord(event, {
      findEventIssues: async () => issues,
      onInvalidRecord,
    });
    expect(result).toBe(issues);
    expect(onInvalidRecord).toHaveBeenCalledWith(event.uri, issues);
  });

  it("returns an empty list without reporting a valid record", async () => {
    const onInvalidRecord = vi.fn();
    expect(
      await checkEventRecord(event, {
        findEventIssues: async () => [],
        onInvalidRecord,
      }),
    ).toEqual([]);
    expect(onInvalidRecord).not.toHaveBeenCalled();
  });

  it("returns null when the check cannot load or answers with a non-list", async () => {
    const onInvalidRecord = vi.fn();
    expect(
      await checkEventRecord(event, {
        findEventIssues: async () => {
          throw new Error("offline");
        },
        onInvalidRecord,
      }),
    ).toBeNull();
    expect(
      await checkEventRecord(event, {
        findEventIssues: async () => "not a list",
        onInvalidRecord,
      }),
    ).toBeNull();
    expect(onInvalidRecord).not.toHaveBeenCalled();
  });
});
