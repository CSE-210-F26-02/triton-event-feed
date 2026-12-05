import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("../src/app.js");
  document.body.replaceChildren();
});

/**
 * Import main.js with a fake app.js, the way the page loads it.
 * @param {() => Promise<void>} startImplementation - what the fake start() does
 * @returns {Promise<{start: import("vitest").Mock}>} - the fake start, to inspect
 */
async function loadEntryWith(startImplementation) {
  const start = vi.fn(startImplementation);
  vi.doMock("../src/app.js", () => ({ APP_ROOT_SELECTOR: "#list", start }));
  await import("../src/main.js");
  return { start };
}

describe("main.js (the page's entry point)", () => {
  it("starts the app on a page with the event list", async () => {
    document.body.innerHTML = '<div id="list"></div>';
    const { start } = await loadEntryWith(async () => {});
    expect(start).toHaveBeenCalledOnce();
  });

  it("does nothing on a page without the event list", async () => {
    const { start } = await loadEntryWith(async () => {});
    expect(start).not.toHaveBeenCalled();
  });

  it("reports a failed start instead of failing silently", async () => {
    document.body.innerHTML = '<div id="list"></div>';
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await loadEntryWith(async () => {
      throw new Error("boom");
    });
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    errors.mockRestore();
  });
});

describe("app.js", () => {
  it("never starts itself when imported", async () => {
    document.body.innerHTML = '<div id="list"></div>';
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await import("../src/app.js");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
