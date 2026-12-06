import { describe, expect, it, vi } from "vitest";
import {
  LINK_COPIED_MESSAGE,
  LINK_COPY_FAILED_MESSAGE,
  blueskyProfileUrl,
  copyEventLink,
} from "../src/events/eventLinks.js";

const EVENT_URI = "at://did:plc:abc/app.communitymap.event/3kabc";

describe("copyEventLink", () => {
  it("copies the shareable URL and confirms", async () => {
    const toast = vi.fn();
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
    expect(await copyEventLink(EVENT_URI, { toast, clipboard })).toBe(true);
    expect(clipboard.writeText.mock.calls[0][0]).toContain(
      "#/event/did:plc:abc/3kabc",
    );
    expect(toast).toHaveBeenCalledWith(LINK_COPIED_MESSAGE);
  });

  it("reports a refused clipboard as an error", async () => {
    const toast = vi.fn();
    const clipboard = { writeText: vi.fn().mockRejectedValue(new Error("no")) };
    expect(await copyEventLink(EVENT_URI, { toast, clipboard })).toBe(false);
    expect(toast).toHaveBeenCalledWith(LINK_COPY_FAILED_MESSAGE, {
      kind: "error",
    });
  });

  it("reports a browser without a clipboard as an error", async () => {
    const toast = vi.fn();
    expect(await copyEventLink(EVENT_URI, { toast, clipboard: null })).toBe(
      false,
    );
    expect(toast).toHaveBeenCalledWith(LINK_COPY_FAILED_MESSAGE, {
      kind: "error",
    });
  });
});

describe("eventLinks.blueskyProfileUrl", () => {
  it("prefers the handle, falls back to the DID, else null", () => {
    expect(blueskyProfileUrl("alice.bsky.social", "did:plc:abc")).toBe(
      "https://bsky.app/profile/alice.bsky.social",
    );
    expect(blueskyProfileUrl(undefined, "did:plc:abc")).toBe(
      "https://bsky.app/profile/did:plc:abc",
    );
    expect(blueskyProfileUrl("../evil", "nope")).toBeNull();
  });
});

describe("eventLinks.blueskyProfileUrl edge cases", () => {
  it("ignores values that are not strings", () => {
    expect(blueskyProfileUrl(42, { startsWith: () => true })).toBeNull();
    expect(blueskyProfileUrl(null, 7)).toBeNull();
    expect(blueskyProfileUrl()).toBeNull();
  });
});
