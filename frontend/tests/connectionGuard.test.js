/**
 * src/connectionGuard.js: the actions that write over the network are held back while
 * offline, and the user is told why (#30).
 */
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTION_REQUIRED_ACTIONS,
  CONNECTION_REQUIRED_MESSAGES,
  connectionRequiredMessage,
  createConnectionGuard,
} from "../src/connectionGuard.js";

/**
 * A guard whose connection the test controls.
 * @param {boolean} online - whether the browser is online
 * @returns {{guard: ReturnType<typeof createConnectionGuard>,
 *   explain: import("vitest").Mock}} - the guard and its message mock
 */
function guardWhile(online) {
  const explain = vi.fn();
  return {
    guard: createConnectionGuard({ isOnline: () => online, explain }),
    explain,
  };
}

describe("connection-required messages", () => {
  it("has a message for every action, each saying a connection is needed", () => {
    for (const actionName of Object.values(CONNECTION_REQUIRED_ACTIONS))
      expect(connectionRequiredMessage(actionName)).toMatch(
        /needs? a connection\. You're offline/,
      );
  });

  it("tells a would-be poster that posting needs a connection", () => {
    expect(CONNECTION_REQUIRED_MESSAGES.postEvent).toMatch(
      /^Posting an event needs a connection/,
    );
  });

  it.each([["unknown"], ["toString"], [undefined]])(
    "refuses the unknown action %s",
    (actionName) => {
      expect(() => connectionRequiredMessage(actionName)).toThrow(TypeError);
    },
  );
});

describe("createConnectionGuard", () => {
  it("allows every action while online, saying nothing", () => {
    const { guard, explain } = guardWhile(true);
    expect(guard.allows(CONNECTION_REQUIRED_ACTIONS.subscribe)).toBe(true);
    expect(explain).not.toHaveBeenCalled();
  });

  it("holds an action back while offline, explaining why", () => {
    const { guard, explain } = guardWhile(false);
    expect(guard.allows(CONNECTION_REQUIRED_ACTIONS.postEvent)).toBe(false);
    expect(explain).toHaveBeenCalledWith(
      CONNECTION_REQUIRED_MESSAGES.postEvent,
    );
  });

  it("reads the connection at each press, not when created", () => {
    let online = false;
    const explain = vi.fn();
    const guard = createConnectionGuard({ isOnline: () => online, explain });
    expect(guard.allows(CONNECTION_REQUIRED_ACTIONS.editEvent)).toBe(false);
    online = true;
    expect(guard.allows(CONNECTION_REQUIRED_ACTIONS.editEvent)).toBe(true);
  });

  it("refuses missing dependencies", () => {
    expect(() => createConnectionGuard()).toThrow(TypeError);
    expect(() => createConnectionGuard({ isOnline: () => true })).toThrow(
      TypeError,
    );
  });
});

describe("guard", () => {
  it("runs the wrapped action with its arguments while online", () => {
    const { guard } = guardWhile(true);
    const action = vi.fn(() => "done");
    const guardedAction = guard.guard(
      CONNECTION_REQUIRED_ACTIONS.subscribe,
      action,
    );
    expect(guardedAction("event", 2)).toBe("done");
    expect(action).toHaveBeenCalledWith("event", 2);
  });

  it("skips the wrapped action while offline, explaining why", () => {
    const { guard, explain } = guardWhile(false);
    const action = vi.fn();
    const guardedAction = guard.guard(
      CONNECTION_REQUIRED_ACTIONS.deleteEvent,
      action,
    );
    expect(guardedAction("event")).toBeUndefined();
    expect(action).not.toHaveBeenCalled();
    expect(explain).toHaveBeenCalledWith(
      CONNECTION_REQUIRED_MESSAGES.deleteEvent,
    );
  });

  it("fails when wrapping, not when pressed, for a misspelt action or a non-function", () => {
    const { guard } = guardWhile(true);
    expect(() => guard.guard("postEvnt", () => {})).toThrow(TypeError);
    expect(() =>
      guard.guard(CONNECTION_REQUIRED_ACTIONS.postEvent, "not a function"),
    ).toThrow(TypeError);
  });
});
