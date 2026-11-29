import { describe, expect, it, vi } from "vitest";
import { returnToRoute } from "../src/login/loginSetup.js";

/**
 * A fake location and history whose replaceState calls the test can read.
 * @returns {{location: object, history: {replaceState: Function}}} - the fakes
 */
const fakeBrowser = () => ({
  location: { pathname: "/app/", search: "?x=1" },
  history: { replaceState: vi.fn() },
});

describe("returnToRoute", () => {
  it("restores a route hash, keeping the path and query", () => {
    const browser = fakeBrowser();
    returnToRoute("#/event/did:plc:abc/3kabc", browser);
    expect(browser.history.replaceState).toHaveBeenCalledWith(
      null,
      "",
      "/app/?x=1#/event/did:plc:abc/3kabc",
    );
  });

  it("ignores anything that is not a route hash", () => {
    for (const returnTo of [
      null,
      undefined,
      42,
      "#main",
      "https://evil.test",
    ]) {
      const browser = fakeBrowser();
      returnToRoute(returnTo, browser);
      expect(browser.history.replaceState).not.toHaveBeenCalled();
    }
  });
});
