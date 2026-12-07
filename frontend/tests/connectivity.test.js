/**
 * src/connectivity.js: whether the browser has a network connection (#30).
 */
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTIVITY_EVENT_NAMES,
  isBrowserOnline,
  watchConnectivity,
} from "../src/connectivity.js";

describe("isBrowserOnline", () => {
  it("is false only when the browser reports being offline", () => {
    expect(isBrowserOnline({ onLine: false })).toBe(false);
    expect(isBrowserOnline({ onLine: true })).toBe(true);
  });

  it("assumes online when the browser does not say (nothing held back by mistake)", () => {
    expect(isBrowserOnline({})).toBe(true);
    expect(isBrowserOnline(null)).toBe(true);
  });

  it("reads the page's navigator by default", () => {
    vi.stubGlobal("navigator", { onLine: false });
    try {
      expect(isBrowserOnline()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("watchConnectivity", () => {
  it("reports going offline and coming back online", () => {
    const eventTarget = new EventTarget();
    const onChange = vi.fn();
    watchConnectivity(onChange, { eventTarget });
    eventTarget.dispatchEvent(new Event(CONNECTIVITY_EVENT_NAMES.offline));
    eventTarget.dispatchEvent(new Event(CONNECTIVITY_EVENT_NAMES.online));
    expect(onChange.mock.calls).toEqual([[false], [true]]);
  });

  it("stops reporting once stopped", () => {
    const eventTarget = new EventTarget();
    const onChange = vi.fn();
    const stopWatching = watchConnectivity(onChange, { eventTarget });
    stopWatching();
    eventTarget.dispatchEvent(new Event(CONNECTIVITY_EVENT_NAMES.offline));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does nothing (and does not throw) without a place to listen", () => {
    const onChange = vi.fn();
    const stopWatching = watchConnectivity(onChange, { eventTarget: null });
    expect(() => stopWatching()).not.toThrow();
  });

  it("refuses a missing callback", () => {
    expect(() => watchConnectivity(undefined)).toThrow(TypeError);
  });
});
