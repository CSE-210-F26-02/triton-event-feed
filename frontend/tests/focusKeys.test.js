import { afterEach, describe, expect, it } from "vitest";
import {
  FOCUS_KEY_PREFIXES,
  LOAD_MORE_FOCUS_KEY,
  openEventFocusKey,
  openGroupFocusKey,
  readFocusedKey,
  restoreFocusByKey,
  subscribeFocusKey,
  tagFilterFocusKey,
} from "../src/views/focusKeys.js";

afterEach(() => document.body.replaceChildren());

/** An event URI with colons and slashes, as real AT URIs have. */
const EVENT_URI = "at://did:plc:abc/app.communitymap.event/1";

/**
 * A button carrying a focus key, attached to the page.
 * @param {string} focusKey - its data-focus-key
 * @returns {HTMLButtonElement} - the button
 */
function attachKeyedButton(focusKey) {
  const button = document.createElement("button");
  button.dataset.focusKey = focusKey;
  document.body.append(button);
  return button;
}

describe("focus key builders", () => {
  it("start each key with its kind's prefix", () => {
    expect(FOCUS_KEY_PREFIXES).toEqual({
      openEvent: "open",
      openGroup: "group",
      tagFilter: "tag",
      subscribe: "subscribe",
    });
    expect(openEventFocusKey(EVENT_URI)).toBe(`open:${EVENT_URI}`);
    expect(openGroupFocusKey(EVENT_URI)).toBe(`group:${EVENT_URI}`);
    expect(tagFilterFocusKey(EVENT_URI, "music")).toBe(
      `tag:${EVENT_URI}:music`,
    );
    expect(subscribeFocusKey(EVENT_URI)).toBe(`subscribe:${EVENT_URI}`);
    expect(LOAD_MORE_FOCUS_KEY).toBe("load-more");
  });
});

describe("readFocusedKey", () => {
  it("reads the focused element's key, and nothing when it has none", () => {
    attachKeyedButton("tag:x").focus();
    expect(readFocusedKey()).toBe("tag:x");
    document.activeElement.blur();
    expect(readFocusedKey()).toBeUndefined();
    expect(readFocusedKey({ activeElement: null })).toBeUndefined();
  });
});

describe("restoreFocusByKey", () => {
  it("focuses the control with the key, even one with CSS-special characters", () => {
    attachKeyedButton("open:a");
    const target = attachKeyedButton(`tag:${EVENT_URI}:"quoted" [tag]`);
    restoreFocusByKey(document.body, `tag:${EVENT_URI}:"quoted" [tag]`);
    expect(document.activeElement).toBe(target);
  });

  it("does nothing for a missing key or one no control carries", () => {
    const button = attachKeyedButton("open:a");
    button.focus();
    restoreFocusByKey(document.body, undefined);
    restoreFocusByKey(document.body, "open:b");
    expect(document.activeElement).toBe(button);
  });
});
