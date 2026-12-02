/**
 * Map workspace displayed alongside the event list. Leaflet loads once on first render.
 * The tile provider is configuration so it can be swapped (e.g. Overture/Protomaps).
 * @module views/mapView
 */
import { h } from "../dom.js";
import { coordsOf } from "../filters.js";
import { formatTimeWindow } from "../format.js";

const MAP_TRANSITION_SECONDS = 0.7;
const PIN_SIZE = [26, 32];
const PIN_ANCHOR = [13, 30];
const OVERVIEW_EDGE_GAP = 24;

/** Default map configuration. Override any field via createMapView({config}). */
export const MAP_CONFIG = Object.freeze({
  leafletJs: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  leafletCss: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  tileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution:
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
  center: [32.8801, -117.234], // UCSD
  zoom: 15,
});

/**
 * Pure: events → marker descriptors (only events with valid coordinates).
 * @param {object[]} events
 * @param {{locale?: string, timeZone?: string}} [opts]
 * @returns {{uri: string, lat: number, lng: number, title: string, subtitle: string}[]}
 */
export function buildMarkers(events, opts = {}) {
  return (events || []).flatMap((ev) => {
    const c = coordsOf(ev);
    if (!c) return [];
    const when = formatTimeWindow(ev.startsAt, ev.endsAt, opts);
    return [
      {
        uri: ev.uri,
        lat: c.lat,
        lng: c.lng,
        title: ev.name,
        subtitle: `${when} · ${ev.location?.name ?? ""}`,
      },
    ];
  });
}

let leafletPromise = null;

/**
 * Inject Leaflet's CSS + script once and resolve with window.L.
 * @param {typeof MAP_CONFIG} config
 * @returns {Promise<any>}
 */
export function loadLeaflet(config = MAP_CONFIG) {
  if (globalThis.L) return Promise.resolve(globalThis.L);
  leafletPromise ??= new Promise((resolve, reject) => {
    document.head.append(
      h("link", { rel: "stylesheet", href: config.leafletCss }),
    );
    const script = h("script", { src: config.leafletJs, async: true });
    script.onload = () => resolve(globalThis.L);
    script.onerror = () => {
      leafletPromise = null;
      script.remove();
      reject(new Error("Map library failed to load"));
    };
    document.head.append(script);
  });
  return leafletPromise;
}

/**
 * Create the map view.
 * @param {HTMLElement} root
 * @param {{onSelect?: (uri: string) => void, config?: Partial<typeof MAP_CONFIG>,
 *   load?: (c: typeof MAP_CONFIG) => Promise<any>}} [opts]
 * @returns {{show(events: object[]): Promise<void>, focusEvent(uri: string): void,
 *   restoreOverview(): void}}
 */
export function createMapView(
  root,
  { onSelect, config = {}, load = loadLeaflet } = {},
) {
  const cfg = { ...MAP_CONFIG, ...config };
  let map = null;
  let layer = null;
  let leaflet = null;
  let initializing = null;
  let renderSequence = 0;
  const pins = new Map();
  let selectedUri = null;
  let pendingFocus = false;
  let showingOverview = true;

  function stylePin(uri, selected) {
    const pin = pins.get(uri);
    if (!pin) return;
    pin.getElement().classList.toggle("event-map-pin--selected", selected);
    pin.setZIndexOffset(selected ? 1000 : 0);
  }

  function selectPin(uri) {
    stylePin(selectedUri, false);
    selectedUri = uri;
    stylePin(uri, true);
  }

  function prefersReducedMotion() {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  }

  function moveView(center, zoom) {
    if (prefersReducedMotion()) {
      map.setView(center, zoom, { animate: false });
    } else {
      map.flyTo(center, zoom, { duration: MAP_TRANSITION_SECONDS });
    }
  }

  function zoomToPin(pin) {
    showingOverview = false;
    const zoom = Math.max(map.getZoom(), Math.min(18, cfg.maxZoom));
    moveView(pin.getLatLng(), zoom);
  }

  function zoomToSelected() {
    const pin = pins.get(selectedUri);
    if (!pin) return;
    pendingFocus = false;
    zoomToPin(pin);
  }

  function focusEvent(uri) {
    if (uri === selectedUri && !showingOverview) return;
    selectPin(uri);
    pendingFocus = true;
    zoomToSelected();
  }

  function restoreOverview() {
    pendingFocus = false;
    showingOverview = true;
    if (pins.size) fitPins({ animate: true });
    else if (map) moveView(cfg.center, cfg.zoom);
  }

  function fitPins({ animate = false } = {}) {
    if (!pins.size) return;
    const bounds = Array.from(pins.values(), (pin) => pin.getLatLng());
    const [width, height] = PIN_SIZE;
    const [anchorX, anchorY] = PIN_ANCHOR;
    // Leaflet fits the anchor points. Include each pin's full visible area.
    const options = {
      maxZoom: 17,
      paddingTopLeft: [
        OVERVIEW_EDGE_GAP + anchorX,
        OVERVIEW_EDGE_GAP + anchorY,
      ],
      paddingBottomRight: [
        OVERVIEW_EDGE_GAP + width - anchorX,
        OVERVIEW_EDGE_GAP + height - anchorY,
      ],
    };
    if (animate && !prefersReducedMotion()) {
      map.flyToBounds(bounds, { ...options, duration: MAP_TRANSITION_SECONDS });
    } else {
      map.fitBounds(bounds, { ...options, animate: false });
    }
  }

  async function ensureMap() {
    if (map) return map;
    if (!initializing) {
      root.replaceChildren(h("p", { role: "status" }, "Loading map…"));
      initializing = (async () => {
        const L = await load(cfg);
        leaflet = L;
        const el = h("div", {
          class: "map",
          role: "region",
          "aria-label": "Event map",
        });
        root.replaceChildren(
          el,
          h(
            "p",
            { class: "visually-hidden" },
            "All events are also available in the adjacent event list.",
          ),
        );
        map = L.map(el).setView(cfg.center, cfg.zoom);
        L.tileLayer(cfg.tileUrl, {
          maxZoom: cfg.maxZoom,
          attribution: cfg.attribution,
        }).addTo(map);
        layer = L.layerGroup().addTo(map);
        const resizeMap = () => {
          map.invalidateSize();
          if (showingOverview) fitPins();
        };
        globalThis.addEventListener("resize", resizeMap);
        if (globalThis.ResizeObserver) {
          const observer = new ResizeObserver(resizeMap);
          observer.observe(el);
        }
        return map;
      })().catch((err) => {
        initializing = null;
        throw err;
      });
    }
    return initializing;
  }

  async function show(events) {
    const sequence = ++renderSequence;
    try {
      await ensureMap();
    } catch {
      if (sequence !== renderSequence) return;
      root.replaceChildren(
        h(
          "p",
          { class: "notice notice--error", role: "alert" },
          "The map could not load (poor connection?). The list view still works.",
        ),
      );
      return;
    }
    if (sequence !== renderSequence) return;
    const L = leaflet;
    layer.clearLayers();
    pins.clear();
    const markers = buildMarkers(events);
    const icon = L.divIcon({
      className: "event-map-pin",
      iconSize: PIN_SIZE,
      iconAnchor: PIN_ANCHOR,
    });
    for (const m of markers) {
      const pin = L.marker([m.lat, m.lng], { title: m.title, icon }).addTo(
        layer,
      );
      pin.getElement().setAttribute("aria-label", `${m.title}. ${m.subtitle}`);
      pin.on("click", () => {
        pendingFocus = false;
        selectPin(m.uri);
        zoomToPin(pin);
        onSelect?.(m.uri);
      });
      pins.set(m.uri, pin);
    }
    map.invalidateSize();
    const hasSelection = pins.has(selectedUri);
    if (showingOverview || !hasSelection) {
      showingOverview = true;
      fitPins();
    }
    if (hasSelection) {
      stylePin(selectedUri, true);
      if (pendingFocus) zoomToSelected();
    }
  }

  return { show, focusEvent, restoreOverview };
}
