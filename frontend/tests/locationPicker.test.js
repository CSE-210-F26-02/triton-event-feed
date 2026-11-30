import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SEARCH_UNAVAILABLE,
  createLocationPicker,
  formatLatLng,
  parseLatLng,
} from "../src/views/locationPicker.js";
import { MAP_CONFIG } from "../src/views/mapView.js";

const GEISEL = {
  name: "Geisel Library",
  address: "9500 Gilman Drive, San Diego",
  lat: 32.88106,
  lng: -117.23755,
  label: "Geisel Library — 9500 Gilman Drive, San Diego",
};

/** Leaflet stand-in that records views/markers and lets tests fire events. */
function fakeLeaflet() {
  const state = { map: null, markers: [] };
  const on = (obj) => {
    obj.handlers = {};
    obj.on = (type, fn) => {
      obj.handlers[type] = fn;
      return obj;
    };
    obj.fire = (type, e) => obj.handlers[type]?.(e);
    return obj;
  };
  const L = {
    map: vi.fn(() => {
      const map = on({
        view: null,
        zoom: null,
        setView(center, zoom) {
          this.view = center;
          this.zoom = zoom;
          return this;
        },
        getZoom() {
          return this.zoom;
        },
        getCenter() {
          return { lat: this.view[0], lng: this.view[1] };
        },
        invalidateSize() {},
        remove: vi.fn(),
      });
      state.map = map;
      return map;
    }),
    tileLayer: vi.fn(() => ({ addTo: () => ({}) })),
    marker: vi.fn((latlng, opts) => {
      const marker = on({
        latlng,
        opts,
        addTo() {
          return this;
        },
        setLatLng(ll) {
          this.latlng = ll;
          return this;
        },
        getLatLng() {
          return { lat: this.latlng[0], lng: this.latlng[1] };
        },
      });
      state.markers.push(marker);
      return marker;
    }),
  };
  return { L, state };
}

async function setup(opts = {}) {
  const { L, state } = fakeLeaflet();
  const picker = createLocationPicker({
    load: async () => L,
    debounceMs: 0,
    ...opts,
  });
  document.body.replaceChildren(picker.element);
  await picker.ready;
  const $ = (sel) => picker.element.querySelector(sel);
  return { picker, L, state, $ };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function type(input, text) {
  input.value = text;
  input.dispatchEvent(new Event("input"));
  await tick(); // debounce (0 ms)
  await tick(); // search promise
}

afterEach(() => document.body.replaceChildren());

describe("parseLatLng / formatLatLng", () => {
  it("accepts in-range pairs only", () => {
    expect(parseLatLng("32.88", "-117.2")).toEqual({ lat: 32.88, lng: -117.2 });
    expect(parseLatLng("", "1")).toBeNull();
    expect(parseLatLng(undefined, undefined)).toBeNull();
    expect(parseLatLng("91", "0")).toBeNull();
    expect(parseLatLng("x", "0")).toBeNull();
  });

  it("formats to 5 decimals", () => {
    expect(formatLatLng({ lat: 32.881064, lng: -117.237551 })).toBe(
      "32.88106, -117.23755",
    );
    expect(formatLatLng(null)).toBe("No location set");
  });
});

describe("location picker", () => {
  it("centers the mini-map on UCSD with no pin for a new event", async () => {
    const { picker, state, $ } = await setup();
    expect(state.map.view).toEqual(MAP_CONFIG.center);
    expect(state.markers).toHaveLength(0);
    expect(picker.getValue()).toBeNull();
    expect($("#c-location-coords").textContent).toBe("No location set");
  });

  it("starts at the event's pin when editing", async () => {
    const { picker, state } = await setup({
      initial: { lat: "32.8797", lng: "-117.2362" },
    });
    expect(picker.getValue()).toEqual({ lat: 32.8797, lng: -117.2362 });
    expect(state.map.view).toEqual([32.8797, -117.2362]);
    expect(state.markers[0].latlng).toEqual([32.8797, -117.2362]);
    expect(state.markers[0].opts.draggable).toBe(true);
  });

  it("search: suggestions appear, picking one moves the pin and reports the place", async () => {
    const geocoder = { search: vi.fn(async () => [GEISEL]) };
    const onPick = vi.fn();
    const { picker, state, $ } = await setup({ geocoder, onPick });
    const search = $("#c-location-search");

    await type(search, "Ge"); // too short: no request
    expect(geocoder.search).not.toHaveBeenCalled();

    await type(search, "Geisel Library");
    expect(geocoder.search).toHaveBeenCalledWith(
      "Geisel Library",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(search.getAttribute("aria-expanded")).toBe("true");
    const options = picker.element.querySelectorAll("[role=option]");
    expect([...options].map((o) => o.textContent)).toEqual([GEISEL.label]);

    // Keyboard: ArrowDown highlights, Enter picks (and never submits the form).
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(search.getAttribute("aria-activedescendant")).toBe(
      "c-location-opt-0",
    );
    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
    });
    search.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);

    expect(picker.getValue()).toEqual({ lat: 32.88106, lng: -117.23755 });
    expect($("[name=lat]").value).toBe("32.881060");
    expect(state.markers[0].latlng).toEqual([32.88106, -117.23755]);
    expect(state.map.view).toEqual([32.88106, -117.23755]);
    expect($("#c-location-coords").textContent).toBe(
      "Pin at 32.88106, -117.23755",
    );
    expect(onPick).toHaveBeenCalledWith(GEISEL);
    expect(search.getAttribute("aria-expanded")).toBe("false");
  });

  it("drop pin: switching mode shows the hint; click places and drag moves the pin", async () => {
    const { picker, state, $ } = await setup({ geocoder: { search: vi.fn() } });
    const pinRadio = $("input[value=pin]");
    pinRadio.checked = true;
    pinRadio.dispatchEvent(new Event("change", { bubbles: true }));
    expect(picker.mode()).toBe("pin");
    expect($(".location-picker__search").hidden).toBe(true);
    expect($(".location-picker__pinhint").hidden).toBe(false);
    expect(picker.focusTarget()).toBe($("#c-location-map"));

    state.map.fire("click", { latlng: { lat: 32.879, lng: -117.236 } });
    expect(picker.getValue()).toEqual({ lat: 32.879, lng: -117.236 });
    expect(state.markers).toHaveLength(1);

    const marker = state.markers[0];
    marker.setLatLng([32.8805, -117.2371]);
    marker.fire("dragend");
    expect(picker.getValue()).toEqual({ lat: 32.8805, lng: -117.2371 });
    expect($("#c-location-coords").textContent).toBe(
      "Pin at 32.88050, -117.23710",
    );
    // A second click moves the same marker rather than adding another.
    state.map.fire("click", { latlng: { lat: 32.88, lng: -117.23 } });
    expect(state.markers).toHaveLength(1);
  });

  it("keyboard users can drop the pin at the map center with Enter", async () => {
    const { picker, $ } = await setup();
    $("#c-location-map").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", cancelable: true }),
    );
    expect(picker.getValue()).toEqual({
      lat: MAP_CONFIG.center[0],
      lng: MAP_CONFIG.center[1],
    });
  });

  it("geocoder failure shows an alert and pin dropping still works", async () => {
    const geocoder = {
      search: vi.fn(async () => {
        throw new Error("Search is unavailable");
      }),
    };
    const { picker, state, $ } = await setup({ geocoder });
    await type($("#c-location-search"), "Geisel Library");
    const alert = $(".location-picker__alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.hidden).toBe(false);
    expect(alert.textContent).toBe(SEARCH_UNAVAILABLE);

    state.map.fire("click", { latlng: { lat: 32.88, lng: -117.23 } });
    expect(picker.getValue()).toEqual({ lat: 32.88, lng: -117.23 });
  });

  it("shows 'no places found' for an empty result", async () => {
    const { picker, $ } = await setup({ geocoder: { search: async () => [] } });
    await type($("#c-location-search"), "zzzzzz");
    expect(picker.element.querySelector("[role=option]")).toBeNull();
    expect($(".location-picker__empty").textContent).toMatch(/No places/);
  });

  it("never asks for GPS unless 'Use my location' is pressed", async () => {
    const geo = { request: vi.fn(async () => ({ lat: 32.87, lng: -117.22 })) };
    const { picker, state, $ } = await setup({
      geo,
      geocoder: { search: async () => [GEISEL] },
    });
    await type($("#c-location-search"), "Geisel Library");
    state.map.fire("click", { latlng: { lat: 32.88, lng: -117.23 } });
    expect(geo.request).not.toHaveBeenCalled();

    $("[data-action=locate]").click();
    await tick();
    expect(geo.request).toHaveBeenCalledTimes(1);
    expect(picker.getValue()).toEqual({ lat: 32.87, lng: -117.22 });
  });

  it("hides 'Use my location' when geolocation is not provided", async () => {
    const { $ } = await setup();
    expect($("[data-action=locate]").hidden).toBe(true);
  });

  it("still offers search when the map library fails to load", async () => {
    const picker = createLocationPicker({
      load: async () => {
        throw new Error("Map library failed to load");
      },
    });
    await picker.ready;
    expect(picker.element.querySelector("#c-location-map").textContent).toMatch(
      /Map unavailable/,
    );
    expect(picker.element.querySelector("#c-location-search")).not.toBeNull();
  });

  it("destroy() removes the Leaflet map", async () => {
    const { picker, state } = await setup();
    picker.destroy();
    expect(state.map.remove).toHaveBeenCalled();
  });
});
