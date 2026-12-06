import { describe, expect, it, vi } from "vitest";
import {
  accountHeaderItems,
  createAccountHeader,
  withThemeToggle,
} from "../src/views/accountHeader.js";

/**
 * Actions whose calls the tests can inspect.
 * @returns {import('../src/views/accountHeader.js').AccountHeaderActions} - mocks
 */
const mockActions = () => ({
  onLogin: vi.fn(),
  onLogout: vi.fn(),
  onCompose: vi.fn(),
  onOpenSubscriptions: vi.fn(),
});

const labels = (items) => items.map((item) => item.textContent);

describe("accountHeader", () => {
  it("shows the handle, My subscriptions, Log out and Create event when logged in", () => {
    const actions = mockActions();
    const items = accountHeaderItems(
      {
        account: { did: "did:plc:host", handle: "host.test" },
        isDemoMode: false,
        canPost: true,
      },
      actions,
    );
    expect(labels(items)).toEqual([
      "@host.test",
      "My subscriptions",
      "Log out",
      "Create event",
    ]);
    items[1].click();
    items[2].click();
    items[3].click();
    expect(actions.onOpenSubscriptions).toHaveBeenCalledOnce();
    expect(actions.onLogout).toHaveBeenCalledOnce();
    expect(actions.onCompose).toHaveBeenCalledOnce();
  });

  it("falls back to the DID when the handle is unknown", () => {
    const items = accountHeaderItems(
      { account: { did: "did:plc:host" }, isDemoMode: false, canPost: false },
      mockActions(),
    );
    expect(items[0].textContent).toBe("@did:plc:host");
  });

  it("shows Log in, plus the demo badge and Create event in demo mode", () => {
    const actions = mockActions();
    const items = accountHeaderItems(
      { account: null, isDemoMode: true, canPost: true },
      actions,
    );
    expect(labels(items)).toEqual(["Demo mode", "Log in", "Create event"]);
    items[1].click();
    expect(actions.onLogin).toHaveBeenCalledOnce();
  });

  it("only offers Log in to a logged-out visitor", () => {
    const items = accountHeaderItems(
      { account: null, isDemoMode: false, canPost: false },
      mockActions(),
    );
    expect(labels(items)).toEqual(["Log in"]);
  });

  it("render replaces the root's children with the current state", () => {
    const root = document.createElement("div");
    root.append(document.createElement("span"));
    let state = { account: null, isDemoMode: false, canPost: false };
    const header = createAccountHeader(root, {
      getState: () => state,
      ...mockActions(),
    });
    header.render();
    expect(labels([...root.children])).toEqual(["Log in"]);
    state = { ...state, canPost: true };
    header.render();
    expect(labels([...root.children])).toEqual(["Log in", "Create event"]);
  });

  it("refuses a missing root element", () => {
    expect(() =>
      createAccountHeader(null, { getState: () => ({}), ...mockActions() }),
    ).toThrow(TypeError);
  });

  it("keeps the theme button after the account name, before the first button (#13)", () => {
    const root = document.createElement("div");
    const themeToggle = document.createElement("button");
    themeToggle.id = "theme-toggle";
    const header = createAccountHeader(root, {
      ...mockActions(),
      themeToggle,
      getState: () => ({
        account: { did: "did:plc:host", handle: "host.test" },
        isDemoMode: false,
      }),
    });
    header.render();
    header.render();
    const order = [...root.children].map((item) => item.id || item.textContent);
    expect(order[0]).toBe("@host.test");
    expect(order[1]).toBe("theme-toggle");
    expect(root.querySelectorAll("#theme-toggle")).toHaveLength(1);
  });

  it("puts the theme button last when no item is a button", () => {
    const badge = document.createElement("span");
    const themeToggle = document.createElement("button");
    expect(withThemeToggle([badge], themeToggle)).toEqual([badge, themeToggle]);
    expect(withThemeToggle([badge], null)).toEqual([badge]);
  });
});
