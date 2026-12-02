import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createApi } from "../src/api.js";
import {
  STALE_RESPONSE_HEADER_NAME,
  STALE_RESPONSE_HEADER_VALUE,
} from "../src/serviceWorkerContract.js";

const SERVICE_WORKER_SOURCE = readFileSync(
  resolve(__dirname, "../sw.js"),
  "utf8",
);

/**
 * The string a top-level `const NAME = "...";` line of sw.js declares.
 * @param {string} constantName - e.g. "STALE_RESPONSE_HEADER_NAME"
 * @returns {string|undefined} - the declared string, or undefined when missing
 */
function declaredString(constantName) {
  const declaration = new RegExp(`^const ${constantName} = (".*");$`, "m");
  const match = SERVICE_WORKER_SOURCE.match(declaration);
  return match ? JSON.parse(match[1]) : undefined;
}

describe("service worker contract", () => {
  it("keeps the stale header's wire value, so saved data and old workers stay compatible", () => {
    expect(STALE_RESPONSE_HEADER_NAME).toBe("x-cm-stale");
    expect(STALE_RESPONSE_HEADER_VALUE).toBe("1");
  });

  it("sw.js defaults to the contract's values (the build overwrites them anyway)", () => {
    expect(declaredString("STALE_RESPONSE_HEADER_NAME")).toBe(
      STALE_RESPONSE_HEADER_NAME,
    );
    expect(declaredString("STALE_RESPONSE_HEADER_VALUE")).toBe(
      STALE_RESPONSE_HEADER_VALUE,
    );
  });

  it("sw.js spells the header only through its constant", () => {
    const occurrences = SERVICE_WORKER_SOURCE.split(
      `"${STALE_RESPONSE_HEADER_NAME}"`,
    ).length;
    expect(occurrences - 1).toBe(1);
  });

  it("api.js treats a response carrying the contract's header as stale", async () => {
    const cache = { get: vi.fn(), set: vi.fn() };
    const fetchImpl = vi.fn(
      async () =>
        new Response("{}", {
          status: 200,
          headers: {
            [STALE_RESPONSE_HEADER_NAME]: STALE_RESPONSE_HEADER_VALUE,
          },
        }),
    );
    const api = createApi({ fetchImpl, cache });
    expect(await api.config()).toEqual({ data: {}, stale: true });
    expect(cache.set).not.toHaveBeenCalled();
  });
});
