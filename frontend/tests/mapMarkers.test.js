import { describe, expect, it, vi } from "vitest";
import {
  MARKER_LABEL_PREFIX,
  buildMarkers,
  clusterIcon,
  createMarkerLayer,
  drawPins,
  markPin,
  markerOptions,
  markersFingerprint,
  pinIcon,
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
 * A minimal Leaflet stand-in: markers remember their event handlers and icon.
 * @returns {object} - the fake library
 */
function fakeLeaflet() {
  return {
    marker: vi.fn((position, options) => {
      const pin = {
        position,
        options,
        handlers: {},
        element: document.createElement("div"),
        on: (name, handler) => {
          pin.handlers[name] = handler;
          return pin;
        },
        getElement: () => pin.element,
        setIcon: vi.fn((icon) => (pin.options.icon = icon)),
        setZIndexOffset: vi.fn(),
      };
      return pin;
    }),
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

describe("pins", () => {
  it("draws a CSS pin, red for the selected event", () => {
    const leaflet = fakeLeaflet();
    expect(pinIcon(leaflet, false)).toMatchObject({
      className: "event-map-pin",
      iconSize: [26, 32],
      iconAnchor: [13, 30],
    });
    expect(pinIcon(leaflet, true).className).toBe(
      "event-map-pin event-map-pin--selected",
    );
  });

  it("marks a pin selected or not, keeping its accessible name", () => {
    const leaflet = fakeLeaflet();
    const layer = { clearLayers: vi.fn(), addLayers: vi.fn() };
    const pins = drawPins({ leaflet, layer, markers: [MARKER] });
    const pin = pins.get(MARKER.uri);
    markPin(leaflet, pin, true);
    expect(pin.options.icon.className).toContain("event-map-pin--selected");
    expect(pin.setZIndexOffset).toHaveBeenLastCalledWith(1000);
    expect(pin.element.getAttribute("aria-label")).toBe(
      `${MARKER_LABEL_PREFIX}${MARKER.title}, ${MARKER.subtitle}`,
    );
    markPin(leaflet, pin, false);
    expect(pin.options.icon.className).toBe("event-map-pin");
    expect(pin.setZIndexOffset).toHaveBeenLastCalledWith(0);
    expect(() => markPin(leaflet, undefined, true)).not.toThrow();
  });
});

describe("drawPins", () => {
  it("refills a clustering layer in one call, and a pin opens its event", () => {
    const leaflet = fakeLeaflet();
    const layer = { clearLayers: vi.fn(), addLayers: vi.fn() };
    const onOpen = vi.fn();
    const pins = drawPins({ leaflet, layer, markers: [MARKER], onOpen });
    expect(layer.clearLayers).toHaveBeenCalledOnce();
    const [drawn] = layer.addLayers.mock.calls[0];
    expect(drawn).toEqual([pins.get(MARKER.uri)]);
    const [pin] = drawn;
    expect(pin.position).toEqual([MARKER.lat, MARKER.lng]);
    expect(pin.options).toMatchObject({
      title: MARKER.title,
      alt: `${markerOptions(MARKER.title).alt}, ${MARKER.subtitle}`,
      zIndexOffset: 0,
    });
    // Leaflet makes the pin's element when it is added to the map.
    pin.handlers.add();
    expect(pin.element.getAttribute("aria-label")).toBe(pin.options.alt);
    pin.handlers.click();
    expect(onOpen).toHaveBeenCalledWith(MARKER.uri);
  });

  it("draws the selected event's pin red, on top", () => {
    const leaflet = fakeLeaflet();
    const layer = { clearLayers: vi.fn(), addLayers: vi.fn() };
    const pins = drawPins({
      leaflet,
      layer,
      markers: [MARKER],
      selectedUri: MARKER.uri,
    });
    expect(pins.get(MARKER.uri).options).toMatchObject({
      icon: { className: "event-map-pin event-map-pin--selected" },
      zIndexOffset: 1000,
    });
  });

  it("adds pins one by one to a plain layer", () => {
    const leaflet = fakeLeaflet();
    const layer = { clearLayers: vi.fn(), addLayer: vi.fn() };
    const pins = drawPins({
      leaflet,
      layer,
      markers: [MARKER, { ...MARKER, uri: "at://other" }],
      onOpen: undefined,
    });
    expect(layer.addLayer).toHaveBeenCalledTimes(2);
    expect(() => pins.get("at://other").handlers.click()).not.toThrow();
  });
});
