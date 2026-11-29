import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLazyLoader,
  randomId,
  runInBackground,
  settledOrTimedOut,
} from "../src/util.js";

const BASE32_ID_PATTERN = /^[a-z2-7]+$/;
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/**
 * Fake Web Crypto that fills buffers with a fixed byte sequence.
 * @param {number[]} byteSequence bytes to repeat into each buffer
 * @returns {{getRandomValues: import("vitest").Mock}}
 */
function fakeCrypto(byteSequence) {
  return {
    getRandomValues: vi.fn((buffer) => {
      buffer.forEach((_currentByte, index) => {
        buffer[index] = byteSequence[index % byteSequence.length];
      });
      return buffer;
    }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("randomId", () => {
  it("defaults to 16 lowercase base32 characters", () => {
    const id = randomId();
    expect(id).toHaveLength(16);
    expect(id).toMatch(BASE32_ID_PATTERN);
  });

  it("honours a custom length", () => {
    expect(randomId(24)).toHaveLength(24);
    expect(randomId(1)).toHaveLength(1);
  });

  it("maps bytes onto the alphabet without bias (byte % 32)", () => {
    const crypto = fakeCrypto([0, 25, 26, 31, 32, 255]);
    expect(randomId(6, crypto)).toBe("az27a7");
    expect(crypto.getRandomValues).toHaveBeenCalledOnce();
  });

  it("produces different ids on successive calls", () => {
    expect(randomId(24)).not.toBe(randomId(24));
  });

  it("never falls back to Math.random", () => {
    const mathRandom = vi.spyOn(Math, "random");
    randomId(32);
    expect(mathRandom).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN, "8", null])(
    "rejects invalid length %p",
    (length) => {
      expect(() => randomId(length)).toThrow(RangeError);
    },
  );

  it.each([null, {}, { getRandomValues: "not a function" }])(
    "throws when no secure generator is available (%p)",
    (cryptoImpl) => {
      expect(() => randomId(8, cryptoImpl)).toThrow(/crypto\.getRandomValues/);
    },
  );

  it("uses the global crypto.getRandomValues by default", () => {
    const getRandomValues = vi.fn((bytes) => bytes.fill(33));
    vi.stubGlobal("crypto", { getRandomValues });
    expect(randomId(4)).toBe("bbbb"); // 33 % 32 = 1 -> "b"
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });
});

describe("runInBackground", () => {
  it("logs a rejected task with its description", async () => {
    const logError = vi.fn();
    const failure = new Error("offline");
    runInBackground(Promise.reject(failure), "Loading events", { logError });
    await flush();
    expect(logError).toHaveBeenCalledWith("Loading events failed:", failure);
  });

  it("logs nothing when the task succeeds", async () => {
    const logError = vi.fn();
    runInBackground(Promise.resolve("done"), "Loading events", { logError });
    await flush();
    expect(logError).not.toHaveBeenCalled();
  });

  it("accepts a plain (non-promise) value, e.g. from a synchronous function", async () => {
    const logError = vi.fn();
    expect(runInBackground(undefined, "Nothing", { logError })).toBeUndefined();
    await flush();
    expect(logError).not.toHaveBeenCalled();
  });

  it("logs to console.error by default", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    runInBackground(Promise.reject(new Error("x")), "Starting the app");
    await flush();
    expect(consoleError).toHaveBeenCalledWith(
      "Starting the app failed:",
      expect.any(Error),
    );
    consoleError.mockRestore();
  });
});

describe("createLazyLoader", () => {
  it("loads once, on first use, and shares the result", async () => {
    const load = vi.fn(async () => ({ feature: true }));
    const loadOnce = createLazyLoader(load);
    expect(load).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([loadOnce(), loadOnce()]);
    expect(first).toBe(second);
    expect(await loadOnce()).toBe(first);
    expect(load).toHaveBeenCalledOnce();
  });

  it("forgets a failed load so the next call retries", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("loaded");
    const loadOnce = createLazyLoader(load);
    await expect(loadOnce()).rejects.toThrow("offline");
    await expect(loadOnce()).resolves.toBe("loaded");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("turns a loader that throws synchronously into a rejection", async () => {
    const loadOnce = createLazyLoader(() => {
      throw new Error("bad import");
    });
    await expect(loadOnce()).rejects.toThrow("bad import");
  });

  it("refuses something that is not a function", () => {
    for (const notALoader of [undefined, null, "module.js", {}])
      expect(() => createLazyLoader(notALoader)).toThrow(TypeError);
  });
});

describe("settledOrTimedOut", () => {
  afterEach(() => vi.useRealTimers());

  it("resolves when the task finishes first, and clears its timer", async () => {
    vi.useFakeTimers();
    await settledOrTimedOut(Promise.resolve("events"), 3000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves, without rejecting, when the task fails", async () => {
    await expect(
      settledOrTimedOut(Promise.reject(new Error("offline")), 3000),
    ).resolves.toBeUndefined();
  });

  it("stops waiting when time runs out", async () => {
    vi.useFakeTimers();
    let done = false;
    settledOrTimedOut(new Promise(() => {}), 3000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it("accepts a plain value, and refuses a bad wait", async () => {
    await expect(settledOrTimedOut("done", 0)).resolves.toBeUndefined();
    for (const badWait of [-1, Number.NaN, Infinity, "3000", undefined])
      expect(() => settledOrTimedOut(Promise.resolve(), badWait)).toThrow(
        TypeError,
      );
  });
});
