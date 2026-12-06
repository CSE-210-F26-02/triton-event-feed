/**
 * src/accountErrors.js: the account errors shared by the login and records code.
 * That the login methods and record writers throw it is tested in loginMethod.test.js
 * and accountWriter.test.js.
 */
import { describe, expect, it } from "vitest";
import { NOT_LOGGED_IN_MESSAGE } from "../src/accountErrors.js";

describe("NOT_LOGGED_IN_MESSAGE", () => {
  it("keeps the exact message the record operations throw", () => {
    expect(NOT_LOGGED_IN_MESSAGE).toBe("Not logged in");
  });
});
