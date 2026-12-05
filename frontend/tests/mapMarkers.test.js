import { describe, expect, it, vi } from "vitest";
import {
  MARKER_LABEL_PREFIX,
  buildMarkers,
  clusterIcon,
  createMarkerLayer,
  drawPins,
  markerOptions,
  markerPopup,
  markersFingerprint,
} from "../src/views/map/mapMarkers.js";
import { sampleEvent } from "./helpers.js";

/** One marker, as buildMarkers describes a pin. */
const MARKER = Object.freeze({
  uri: "at://did:plc:abc/app.communitymap.event/1",
  lat: 32.88,
  lng: -117.23,
  title: "Taco Tuesday",
  subtitle: "Tue 7 PM · Price Center",
});

/**
 * A minimal Leaflet stand-in: markers remember their popup content.
 * @returns {object} - the fake library
 */
function fakeLeaflet() {
  return {
    marker: vi.fn((position, options) => ({
      position,
      options,
      bindPopup(content) {
        this.popup = content;
        return this;
      },
    })),
    layerGroup: vi.fn(() => ({ clearLayers: vi.fn(), addLayer: vi.fn() })),
    divIcon: vi.fn((options) => options),
    point: vi.fn((width, height) => [width, height]),
  };
}

describe("buildMarkers", () => {
  it("survives a missing list and leaves out events without a position", () => {
    expect(buildMarkers(undefined)).toEqual([]);
    expect(buildMarkers([sampleEvent({ location: { name: "x" } })])).toEqual(
      [],
    );
  });
});

describe("markerOptions", () => {
  it("names the pin after the event, prefixed for screen readers", () => {
    expect(markerOptions("Study jam")).toEqual({
      title: "Study jam",
      alt: `${MARKER_LABEL_PREFIX}Study jam`,
    });
  });
});

describe("clusterIcon", () => {
  it("sizes the cluster pin by its event count and says what it does", () => {
    const leaflet = fakeLeaflet();
    const sizes = [1, 10, 100].map(
      (eventCount) =>
        clusterIcon(leaflet, { getChildCount: () => eventCount }).className,
    );
    expect(sizes).toEqual([
      "marker-cluster marker-cluster-small",
      "marker-cluster marker-cluster-medium",
      "marker-cluster marker-cluster-large",
    ]);
    const icon = clusterIcon(leaflet, { getChildCount: () => 3 });
    expect(icon.html.textContent).toBe("33 events here, zoom in to see them");
  });
});

describe("createMarkerLayer", () => {
  it("falls back to a plain layer without the clustering plugin", () => {
    const leaflet = fakeLeaflet();
    createMarkerLayer(leaflet);
    expect(leaflet.layerGroup).toHaveBeenCalledOnce();
  });
});

describe("markersFingerprint", () => {
  it("is equal for the same pins and differs when a pin changes", () => {
    expect(markersFingerprint([MARKER])).toBe(
      markersFingerprint([{ ...MARKER }]),
    );
    expect(markersFingerprint([MARKER])).not.toBe(
      markersFingerprint([{ ...MARKER, title: "Other" }]),
    );
    expect(markersFingerprint([])).toBe("[]");
  });
});

describe("markerPopup", () => {
  it("shows the name and time, and Details opens the event", () => {
    const onOpen = vi.fn();
    const popup = markerPopup(MARKER, onOpen);
    expect(popup.querySelector("strong").textContent).toBe(MARKER.title);
    expect(popup.querySelector("span").textContent).toBe(MARKER.subtitle);
    popup.querySelector("button").click();
    expect(onOpen).toHaveBeenCalledWith(MARKER.uri);
    expect(() =>
      markerPopup(MARKER, undefined).querySelector("button").click(),
    ).not.toThrow();
  });
});

describe("drawPins", () => {
  it("refills a clustering layer in one call", () => {
    const leaflet = fakeLeaflet();
    const layer = { clearLayers: vi.fn(), addLayers: vi.fn() };
    drawPins({ leaflet, layer, markers: [MARKER], onOpen: vi.fn() });
    expect(layer.clearLayers).toHaveBeenCalledOnce();
    const [pins] = layer.addLayers.mock.calls[0];
    expect(pins).toHaveLength(1);
    expect(pins[0].position).toEqual([MARKER.lat, MARKER.lng]);
    expect(pins[0].options).toEqual(markerOptions(MARKER.title));
    expect(pins[0].popup.querySelector("strong").textContent).toBe(
      MARKER.title,
    );
  });

  it("adds pins one by one to a plain layer", () => {
    const leaflet = fakeLeaflet();
    const layer = { clearLayers: vi.fn(), addLayer: vi.fn() };
    drawPins({
      leaflet,
      layer,
      markers: [MARKER, { ...MARKER, uri: "at://other" }],
      onOpen: undefined,
    });
    expect(layer.addLayer).toHaveBeenCalledTimes(2);
  });
});
