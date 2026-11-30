import { describe, expect, it, vi } from "vitest";
import { createGeocoder, photonFeatureToPlace } from "../src/geocode.js";
import { jsonResponse } from "./helpers.js";

/** Photon feature for Geisel Library (shape of photon.komoot.io/api results). */
export const geiselFeature = {
  type: "Feature",
  geometry: { type: "Point", coordinates: [-117.23755, 32.88106] },
  properties: {
    name: "Geisel Library",
    housenumber: "9500",
    street: "Gilman Drive",
    city: "San Diego",
    state: "California",
    postcode: "92093",
  },
};

const withJson = (res, body) => ({ ...res, json: async () => body });

describe("photonFeatureToPlace", () => {
  it("maps name, address and [lon, lat] coordinates", () => {
    expect(photonFeatureToPlace(geiselFeature)).toEqual({
      name: "Geisel Library",
      address: "9500 Gilman Drive, San Diego, California 92093",
      lat: 32.88106,
      lng: -117.23755,
      label: "Geisel Library — 9500 Gilman Drive, San Diego, California 92093",
    });
  });

  it("falls back to the street when there is no name, and skips bad geometry", () => {
    const place = photonFeatureToPlace({
      geometry: { coordinates: [-117, 32] },
      properties: { street: "Library Walk" },
    });
    expect(place).toMatchObject({
      name: "Library Walk",
      label: "Library Walk",
    });
    expect(photonFeatureToPlace({ properties: { name: "x" } })).toBeNull();
  });
});

describe("createGeocoder", () => {
  it("queries Photon biased to campus (never the user's position)", async () => {
    const fetchImpl = vi.fn(async () =>
      withJson(jsonResponse({}), { features: [geiselFeature] }),
    );
    const geocoder = createGeocoder({ fetchImpl });
    const places = await geocoder.search(" Geisel Library ");
    expect(places).toHaveLength(1);
    const url = new URL(fetchImpl.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe("https://photon.komoot.io/api/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "Geisel Library",
      limit: "5",
      lat: "32.8801",
      lon: "-117.234",
      lang: "en",
    });
  });

  it("caches results per query (case-insensitive)", async () => {
    const fetchImpl = vi.fn(async () =>
      withJson(jsonResponse({}), { features: [geiselFeature] }),
    );
    const geocoder = createGeocoder({ fetchImpl });
    await geocoder.search("Geisel");
    await geocoder.search("geisel");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await geocoder.search("  ")).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("rejects with a friendly error on HTTP or network failure", async () => {
    const down = createGeocoder({
      fetchImpl: async () => jsonResponse({}, 503),
    });
    await expect(down.search("Geisel")).rejects.toThrow(
      "Search is unavailable",
    );
    const offline = createGeocoder({
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(offline.search("Geisel")).rejects.toThrow(
      "Search is unavailable",
    );
  });

  it("lets aborts through unchanged", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    const geocoder = createGeocoder({
      fetchImpl: async () => {
        throw abort;
      },
    });
    await expect(geocoder.search("Geisel")).rejects.toBe(abort);
  });
});
