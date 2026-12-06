import { describe, expect, it, vi } from "vitest";
import { createSignal } from "../src/signal.js";

describe("signal", () => {
  it("calls every listener with the emitted value", async () => {
    const signal = createSignal();
    const firstListener = vi.fn();
    const secondListener = vi.fn();
    signal.subscribe(firstListener);
    signal.subscribe(secondListener);
    await signal.emit({ loggedIn: true });
    expect(firstListener).toHaveBeenCalledWith({ loggedIn: true });
    expect(secondListener).toHaveBeenCalledWith({ loggedIn: true });
  });

  it("runs listeners synchronously up to their first await", () => {
    const signal = createSignal();
    const listener = vi.fn();
    signal.subscribe(listener);
    signal.emit("now");
    expect(listener).toHaveBeenCalledWith("now");
  });

  it("resolves only after async listeners finish", async () => {
    const signal = createSignal();
    const finished = [];
    signal.subscribe(async () => {
      await Promise.resolve();
      finished.push("async listener");
    });
    await signal.emit();
    expect(finished).toEqual(["async listener"]);
  });

  it("rejects when a listener fails", async () => {
    const signal = createSignal();
    signal.subscribe(() => {
      throw new Error("listener broke");
    });
    await expect(signal.emit()).rejects.toThrow("listener broke");
  });

  it("stops calling a listener after it unsubscribes", async () => {
    const signal = createSignal();
    const listener = vi.fn();
    const unsubscribe = signal.subscribe(listener);
    unsubscribe();
    await signal.emit();
    expect(listener).not.toHaveBeenCalled();
  });

  it("does nothing when nobody listens", async () => {
    await expect(createSignal().emit("ignored")).resolves.toBeUndefined();
  });

  it("refuses a listener that is not a function", () => {
    expect(() => createSignal().subscribe("not a function")).toThrow(TypeError);
  });
});
