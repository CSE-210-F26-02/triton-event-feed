import { describe, expect, it, vi } from "vitest";
import { createDeferredView } from "../src/deferredView.js";

/**
 * A fake view whose methods record their calls.
 * @returns {{open: Function, remove: Function}} - the view
 */
const fakeView = () => ({
  open: vi.fn((event) => `opened ${event}`),
  remove: vi.fn(async () => "removed"),
});

describe("createDeferredView", () => {
  it("loads nothing until a method is called", () => {
    const loadView = vi.fn(async () => fakeView());
    createDeferredView({
      loadView,
      methodNames: ["open"],
      onLoadFailed: vi.fn(),
    });
    expect(loadView).not.toHaveBeenCalled();
  });

  it("loads the view once and forwards every call with its arguments", async () => {
    const view = fakeView();
    const loadView = vi.fn(async () => view);
    const deferred = createDeferredView({
      loadView,
      methodNames: ["open", "remove"],
      onLoadFailed: vi.fn(),
    });
    expect(await deferred.open("a")).toBe("opened a");
    expect(await deferred.remove("b")).toBe("removed");
    await Promise.all([deferred.open("c"), deferred.open("d")]);
    expect(loadView).toHaveBeenCalledOnce();
    expect(view.open.mock.calls).toEqual([["a"], ["c"], ["d"]]);
    expect(view.remove).toHaveBeenCalledWith("b");
  });

  it("only offers the named methods", () => {
    const deferred = createDeferredView({
      loadView: async () => fakeView(),
      methodNames: ["open"],
      onLoadFailed: vi.fn(),
    });
    expect(Object.keys(deferred)).toEqual(["open"]);
  });

  it("reports a failed load, and tries again on the next call", async () => {
    const onLoadFailed = vi.fn();
    const view = fakeView();
    const loadView = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(view);
    const deferred = createDeferredView({
      loadView,
      methodNames: ["open"],
      onLoadFailed,
    });
    expect(await deferred.open("a")).toBeUndefined();
    expect(onLoadFailed).toHaveBeenCalledWith(expect.any(Error));
    expect(await deferred.open("b")).toBe("opened b");
    expect(loadView).toHaveBeenCalledTimes(2);
  });

  it("passes on an error thrown by the real method", async () => {
    const deferred = createDeferredView({
      loadView: async () => ({
        open: () => {
          throw new Error("broken form");
        },
      }),
      methodNames: ["open"],
      onLoadFailed: vi.fn(),
    });
    await expect(deferred.open()).rejects.toThrow("broken form");
  });

  it("refuses bad options", () => {
    const valid = {
      loadView: async () => fakeView(),
      methodNames: ["open"],
      onLoadFailed: () => {},
    };
    for (const badOptions of [
      { ...valid, loadView: "composeView.js" },
      { ...valid, onLoadFailed: null },
      { ...valid, methodNames: [] },
      { ...valid, methodNames: "open" },
      { ...valid, methodNames: ["open", ""] },
      { ...valid, methodNames: [42] },
    ])
      expect(() => createDeferredView(badOptions)).toThrow(TypeError);
  });
});
