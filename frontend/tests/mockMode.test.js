import { describe, expect, it, vi } from "vitest";
import { isMockModeRequested, mockOptions } from "../src/mockMode.js";
import { testMockConfig } from "./helpers.js";

describe("mockMode", () => {
  it("is only on with ?mock in the URL", () => {
    expect(isMockModeRequested("?mock")).toBe(true);
    expect(isMockModeRequested("?a=1&mock=1")).toBe(true);
    expect(isMockModeRequested("")).toBe(false);
    expect(isMockModeRequested("?mockery")).toBe(false);
  });

  it("changes nothing and never reads the mock config without ?mock", async () => {
    const readMockConfig = vi.fn();
    expect(await mockOptions(readMockConfig, "")).toEqual({
      api: {},
      atproto: {},
      createOAuthProvider: null,
      isMock: false,
    });
    expect(readMockConfig).not.toHaveBeenCalled();
  });

  it("returns null when the mock config is invalid", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const readMockConfig = () => {
      throw Object.assign(new Error("bad"), { problems: ["bad prefix"] });
    };
    expect(await mockOptions(readMockConfig, "?mock")).toBeNull();
  });

  it("offers the mock Bluesky (OAuth) login, sharing the app-password login's fake PDS", async () => {
    const mockConfig = await testMockConfig();
    const setup = await mockOptions(() => mockConfig, "?mock");
    expect(setup.isMock).toBe(true);
    expect(typeof setup.atproto.fetchImpl).toBe("function");
    const provider = setup.createOAuthProvider({});
    expect(provider.oAuthSession).toBeNull();
    expect(typeof provider.startOAuthLogin).toBe("function");
  });
});
