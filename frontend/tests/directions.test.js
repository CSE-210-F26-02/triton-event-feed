import { describe, expect, it, vi } from "vitest";
import {
  COORDINATES_COPIED_MESSAGE,
  COORDINATES_COPY_FAILED_MESSAGE,
  copyCoordinates,
  directionLinks,
} from "../src/events/directions.js";

/**
 * An event location, with fields replaced by overrides.
 * @param {object} [locationOverrides] - location fields to replace
 * @returns {object} - an event with that location
 */
const eventAt = (locationOverrides = {}) => ({
  location: {
    name: "Price Center",
    address: "9500 Gilman Dr",
    lat: "32.8797",
    lng: "-117.2362",
    ...locationOverrides,
  },
});

describe("directionLinks", () => {
  it("builds every link from the coordinates, naming the Apple Maps pin", () => {
    const links = directionLinks(eventAt());
    const google = new URL(links.googleMaps);
    expect(google.origin + google.pathname).toBe(
      "https://www.google.com/maps/dir/",
    );
    expect(google.searchParams.get("api")).toBe("1");
    expect(google.searchParams.get("destination")).toBe("32.8797,-117.2362");
    const apple = new URL(links.appleMaps);
    expect(apple.origin).toBe("https://maps.apple.com");
    expect(apple.searchParams.get("ll")).toBe("32.8797,-117.2362");
    expect(apple.searchParams.get("q")).toBe("Price Center");
    expect(links.openStreetMap).toContain("mlat=32.8797&mlon=-117.2362");
    expect(links.coordinatesText).toBe("32.8797, -117.2362");
  });

  it("labels the Apple Maps pin with the coordinates when the place has no name", () => {
    const apple = new URL(directionLinks(eventAt({ name: "" })).appleMaps);
    expect(apple.searchParams.get("q")).toBe("32.8797,-117.2362");
  });

  it("searches by name and address when the coordinates are missing or invalid", () => {
    for (const badPosition of [
      { lat: "", lng: "" },
      { lat: "91", lng: "0" },
    ]) {
      const links = directionLinks(eventAt(badPosition));
      expect(new URL(links.googleMaps).searchParams.get("destination")).toBe(
        "Price Center, 9500 Gilman Dr",
      );
      expect(new URL(links.appleMaps).searchParams.get("daddr")).toBe(
        "Price Center, 9500 Gilman Dr",
      );
      expect(links.coordinatesText).toBeNull();
    }
  });

  it("encodes a place name so it cannot break out of the link", () => {
    const links = directionLinks(
      eventAt({ lat: "", lng: "", name: "A&B #1", address: "" }),
    );
    expect(new URL(links.googleMaps).searchParams.get("destination")).toBe(
      "A&B #1",
    );
    expect(links.googleMaps).not.toContain("#1");
  });

  it.each([null, {}, { location: {} }, { location: { name: 5, lat: "x" } }])(
    "returns no links when the event cannot be located (%j)",
    (event) => {
      expect(directionLinks(event)).toEqual({
        googleMaps: null,
        appleMaps: null,
        openStreetMap: null,
        coordinatesText: null,
      });
    },
  );
});

describe("copyCoordinates", () => {
  it("copies the text and confirms with a toast", async () => {
    const clipboard = { writeText: vi.fn(async () => {}) };
    const toast = vi.fn();
    expect(
      await copyCoordinates("32.8797, -117.2362", { toast, clipboard }),
    ).toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith("32.8797, -117.2362");
    expect(toast).toHaveBeenCalledWith(COORDINATES_COPIED_MESSAGE);
  });

  it("reports a refused clipboard", async () => {
    const clipboard = {
      writeText: vi.fn(async () => {
        throw new Error("denied");
      }),
    };
    const toast = vi.fn();
    expect(await copyCoordinates("1, 2", { toast, clipboard })).toBe(false);
    expect(toast).toHaveBeenCalledWith(COORDINATES_COPY_FAILED_MESSAGE, {
      kind: "error",
    });
  });

  it("reports a missing clipboard or empty text without throwing", async () => {
    const toast = vi.fn();
    expect(await copyCoordinates("1, 2", { toast, clipboard: undefined })).toBe(
      false,
    );
    const clipboard = { writeText: vi.fn() };
    expect(await copyCoordinates("", { toast, clipboard })).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(2);
  });
});
