import { describe, expect, it, vi } from "vitest";
import {
  DEV_LOGIN_LABEL,
  accountHeaderItems,
  createAccountHeader,
  withThemeToggle,
} from "../src/views/accountHeader.js";
import { REQUIRES_CONNECTION_DATASET } from "../src/views/connectionRequired.js";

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
      { account: { did: "did:plc:host" }, isDemoMode: false },
      mockActions(),
    );
    expect(items[0].textContent).toBe("@did:plc:host");
  });

  it("shows the avatar next to the handle when it is known", () => {
    const items = accountHeaderItems(
      {
        account: { did: "did:plc:host", handle: "host.test" },
        avatarUrl: "https://pds.test/xrpc/com.atproto.sync.getBlob?cid=bafy",
        isDemoMode: false,
      },
      mockActions(),
    );
    const avatar = items[0].querySelector("img.avatar");
    expect(avatar.getAttribute("src")).toBe(
      "https://pds.test/xrpc/com.atproto.sync.getBlob?cid=bafy",
    );
    expect(avatar.getAttribute("alt")).toBe(""); // the handle beside it names the account
  });

  it("shows the handle's first letter when the avatar file fails to load", () => {
    const items = accountHeaderItems(
      {
        account: { did: "did:plc:host", handle: "host.test" },
        avatarUrl: "https://pds.test/xrpc/com.atproto.sync.getBlob?cid=gone",
        isDemoMode: false,
      },
      mockActions(),
    );
    items[0].querySelector("img.avatar").dispatchEvent(new Event("error"));
    expect(items[0].querySelector("img.avatar")).toBeNull();
    expect(items[0].querySelector(".avatar--initial").dataset.initial).toBe(
      "H",
    );
  });

  it("shows the handle's first letter until the avatar is known", () => {
    const items = accountHeaderItems(
      {
        account: { did: "did:plc:host", handle: "host.test" },
        isDemoMode: false,
      },
      mockActions(),
    );
    const placeholder = items[0].querySelector(".avatar--initial");
    expect(placeholder.dataset.initial).toBe("H");
    expect(placeholder.getAttribute("aria-hidden")).toBe("true");
    expect(items[0].textContent).toBe("@host.test");
  });

  it("marks an app-password session with a Dev login badge", () => {
    const items = accountHeaderItems(
      {
        account: { did: "did:plc:host", handle: "host.test" },
        isDevLogin: true,
        isDemoMode: false,
      },
      mockActions(),
    );
    expect(labels(items)).toEqual([
      "@host.test",
      DEV_LOGIN_LABEL,
      "My subscriptions",
      "Log out",
      "Create event",
    ]);
    expect(items[1].title).toContain("temporary");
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

  it("marks only New group and Create event as needing a connection (#30)", () => {
    const items = accountHeaderItems(
      { account: null, isDemoMode: true, canPost: true },
      mockActions(),
    );
    const markedLabels = items
      .filter(
        (item) =>
          item.dataset?.requiresConnection ===
          REQUIRES_CONNECTION_DATASET.requiresConnection,
      )
      .map((item) => item.textContent);
    expect(markedLabels).toEqual(["New group", "Create event"]);
  });

  it("offers Log in and Create event (which asks to log in) to a logged-out visitor", () => {
    const actions = mockActions();
    const items = accountHeaderItems(
      { account: null, isDemoMode: false },
      actions,
    );
    expect(labels(items)).toEqual(["Log in", "Create event"]);
    items[1].click();
    expect(actions.onCompose).toHaveBeenCalledOnce();
  });

  it("render replaces the root's children with the current state", () => {
    const root = document.createElement("div");
    root.append(document.createElement("span"));
    let state = { account: null, isDemoMode: false };
    const header = createAccountHeader(root, {
      getState: () => state,
      ...mockActions(),
    });
    header.render();
    expect(labels([...root.children])).toEqual(["Log in", "Create event"]);
    state = { ...state, isDemoMode: true, canPost: true };
    header.render();
    expect(labels([...root.children])).toEqual([
      "Demo mode",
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
