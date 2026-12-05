import { describe, expect, it, vi } from "vitest";
import {
  accountHeaderItems,
  createAccountHeader,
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
  onCreateGroup: vi.fn(),
});

const labels = (items) => items.map((item) => item.textContent);

describe("accountHeader", () => {
  it("shows the handle, My subscriptions, Log out, New group and Create event when logged in", () => {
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
      "New group",
      "Create event",
    ]);
    for (const item of items.slice(1)) item.click();
    expect(actions.onOpenSubscriptions).toHaveBeenCalledOnce();
    expect(actions.onLogout).toHaveBeenCalledOnce();
    expect(actions.onCreateGroup).toHaveBeenCalledOnce();
    expect(actions.onCompose).toHaveBeenCalledOnce();
  });

  it("falls back to the DID when the handle is unknown", () => {
    const items = accountHeaderItems(
      { account: { did: "did:plc:host" }, isDemoMode: false, canPost: false },
      mockActions(),
    );
    expect(items[0].textContent).toBe("@did:plc:host");
  });

  it("shows Log in, plus the demo badge, New group and Create event in demo mode", () => {
    const actions = mockActions();
    const items = accountHeaderItems(
      { account: null, isDemoMode: true, canPost: true },
      actions,
    );
    expect(labels(items)).toEqual([
      "Demo mode",
      "Log in",
      "New group",
      "Create event",
    ]);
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
    expect(labels([...root.children])).toEqual([
      "Log in",
      "New group",
      "Create event",
    ]);
  });

  it("refuses a missing root element", () => {
    expect(() =>
      createAccountHeader(null, { getState: () => ({}), ...mockActions() }),
    ).toThrow(TypeError);
  });
});
