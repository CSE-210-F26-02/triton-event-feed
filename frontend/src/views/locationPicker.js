/**
 * Location picker for the compose form: search a place (geocoder) or drop a draggable
 * pin on a small Leaflet map. The chosen point lives in hidden `lat` / `lng` inputs so
 * the surrounding form reads it like any other field.
 * GPS is only requested when the user presses "Use my location".
 * @module views/locationPicker
 */
import { h } from "../dom.js";
import { MAP_CONFIG, loadLeaflet } from "./mapView.js";

export const SEARCH_UNAVAILABLE =
  "Search is unavailable — switch to Drop pin to set the location manually.";
const MIN_QUERY = 3;
const PIN_ZOOM = 17;

/**
 * Parse a lat/lng pair; null unless both are finite and in range.
 * @param {string|number|undefined} lat
 * @param {string|number|undefined} lng
 * @returns {{lat: number, lng: number}|null}
 */
export function parseLatLng(lat, lng) {
  if (lat === "" || lng === "" || lat == null || lng == null) return null;
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lng: b };
}

/**
 * Human-readable coordinates, 5 decimals (~1 m).
 * @param {{lat: number, lng: number}|null} p
 * @returns {string}
 */
export function formatLatLng(p) {
  return p ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : "No location set";
}

/**
 * Create the picker.
 * @param {{initial?: {lat?: string, lng?: string},
 *   geocoder?: {search(q: string, o?: {signal?: AbortSignal}): Promise<import("../geocode.js").Place[]>}|null,
 *   geo?: {request(): Promise<{lat: number, lng: number}>}|null,
 *   onPick?: (place: import("../geocode.js").Place) => void,
 *   load?: (c: typeof MAP_CONFIG) => Promise<any>, config?: Partial<typeof MAP_CONFIG>,
 *   debounceMs?: number}} [opts]
 * @returns {{element: HTMLElement, getValue(): {lat: number, lng: number}|null,
 *   setValue(lat: number, lng: number, o?: {pan?: boolean}): void,
 *   focusTarget(): HTMLElement, mode(): string, destroy(): void, ready: Promise<void>}}
 */
export function createLocationPicker({
  initial = {},
  geocoder = null,
  geo = null,
  onPick,
  load = loadLeaflet,
  config = {},
  debounceMs = 300,
} = {}) {
  const cfg = { ...MAP_CONFIG, ...config };
  const latInput = h("input", { type: "hidden", name: "lat", id: "c-lat" });
  const lngInput = h("input", { type: "hidden", name: "lng", id: "c-lng" });
  const coords = h("output", {
    class: "location-picker__coords",
    id: "c-location-coords",
    "aria-live": "polite",
  });
  const list = h("ul", {
    class: "location-picker__list",
    id: "c-location-list",
    role: "listbox",
    "aria-label": "Suggestions",
    hidden: true,
  });
  const search = h("input", {
    id: "c-location-search",
    type: "search",
    role: "combobox",
    autocomplete: "off",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    "aria-controls": list.id,
    "aria-describedby": "c-location-err",
    placeholder: "Geisel Library",
  });
  const searchBox = h(
    "div",
    { class: "location-picker__search" },
    h("label", { for: search.id }, "Search for a place or address"),
    h("div", { class: "location-picker__combobox" }, search, list),
  );
  const pinHint = h(
    "p",
    { class: "hint location-picker__pinhint", hidden: true },
    "Click the map to place the pin, then drag it to adjust. With a keyboard, move the map and press Enter to drop the pin at the center.",
  );
  const alert = h("p", {
    class: "notice notice--error location-picker__alert",
    role: "alert",
    hidden: true,
  });
  const mapEl = h(
    "div",
    {
      class: "location-picker__map",
      id: "c-location-map",
      tabindex: "0",
      "aria-label": "Location map. Click to place the pin.",
      "aria-describedby": "c-location-err",
    },
    h("p", { class: "muted", role: "status" }, "Loading map…"),
  );
  const locateBtn = h(
    "button",
    { type: "button", class: "btn", dataset: { action: "locate" } },
    "Use my location",
  );
  if (!geo) locateBtn.hidden = true;
  const err = h("p", { class: "field__error", id: "c-location-err" });

  const radio = (value, label, checked) =>
    h(
      "label",
      { class: "segmented__option" },
      h("input", {
        type: "radio",
        name: "locationMode",
        value,
        checked,
      }),
      h("span", null, label),
    );
  const modes = h(
    "fieldset",
    { class: "segmented" },
    h("legend", { class: "visually-hidden" }, "How to set the location"),
    radio("search", "Search", true),
    radio("pin", "Drop pin", false),
  );

  const element = h(
    "div",
    { class: "field location-picker", id: "c-location" },
    h("span", { class: "field__label", id: "c-location-label" }, "Location"),
    modes,
    searchBox,
    pinHint,
    alert,
    mapEl,
    h("div", { class: "location-picker__footer" }, coords, locateBtn),
    err,
    latInput,
    lngInput,
  );

  let mode = "search";
  let L = null;
  let map = null;
  let marker = null;
  let destroyed = false;
  let timer = null;
  let controller = null;
  let results = [];
  let active = -1;

  function showAlert(msg) {
    alert.textContent = msg;
    alert.hidden = !msg;
  }

  function clearError() {
    err.textContent = "";
    search.setAttribute("aria-invalid", "false");
  }

  function placeMarker(p) {
    if (!map) return;
    if (marker) {
      marker.setLatLng([p.lat, p.lng]);
      return;
    }
    marker = L.marker([p.lat, p.lng], {
      draggable: true,
      autoPan: true,
      title: "Event location (drag to adjust)",
    }).addTo(map);
    marker.on("dragend", () => {
      const ll = marker.getLatLng();
      setValue(ll.lat, ll.lng);
    });
  }

  function setValue(lat, lng, { pan = false } = {}) {
    const p = parseLatLng(lat, lng);
    if (!p) return;
    latInput.value = p.lat.toFixed(6);
    lngInput.value = p.lng.toFixed(6);
    coords.textContent = `Pin at ${formatLatLng(p)}`;
    clearError();
    placeMarker(p);
    if (pan && map)
      map.setView([p.lat, p.lng], Math.max(map.getZoom?.() ?? 0, PIN_ZOOM));
  }

  function getValue() {
    return parseLatLng(latInput.value, lngInput.value);
  }

  // --- map ---
  const start = getValue() ?? parseLatLng(initial.lat, initial.lng);
  if (start) {
    latInput.value = String(initial.lat);
    lngInput.value = String(initial.lng);
    coords.textContent = `Pin at ${formatLatLng(start)}`;
  } else {
    coords.textContent = formatLatLng(null);
  }

  const ready = Promise.resolve()
    .then(() => load(cfg))
    .then((leaflet) => {
      if (destroyed) return;
      L = leaflet;
      mapEl.replaceChildren();
      map = L.map(mapEl, { scrollWheelZoom: false }).setView(
        start ? [start.lat, start.lng] : cfg.center,
        start ? PIN_ZOOM : cfg.zoom,
      );
      L.tileLayer(cfg.tileUrl, {
        maxZoom: cfg.maxZoom,
        attribution: cfg.attribution,
      }).addTo(map);
      map.on("click", (e) => setValue(e.latlng.lat, e.latlng.lng));
      const current = getValue();
      if (current) placeMarker(current);
      // The dialog may still be laying out when Leaflet measures the container.
      setTimeout(() => map?.invalidateSize(), 0);
    })
    .catch(() => {
      if (destroyed) return;
      mapEl.replaceChildren(
        h(
          "p",
          { class: "notice notice--error" },
          "Map unavailable. You can still search for a place.",
        ),
      );
    });

  mapEl.addEventListener("keydown", (e) => {
    if (!map || (e.key !== "Enter" && e.key !== " ")) return;
    if (e.target !== mapEl) return;
    e.preventDefault();
    const c = map.getCenter();
    setValue(c.lat, c.lng);
  });

  // --- mode toggle ---
  modes.addEventListener("change", (e) => {
    mode = e.target.value;
    searchBox.hidden = mode !== "search";
    pinHint.hidden = mode !== "pin";
    closeList();
  });

  // --- search combobox ---
  function closeList() {
    list.hidden = true;
    list.replaceChildren();
    search.setAttribute("aria-expanded", "false");
    search.removeAttribute("aria-activedescendant");
    results = [];
    active = -1;
  }

  function highlight(i) {
    active = i;
    [...list.children].forEach((li, j) =>
      li.setAttribute("aria-selected", String(j === i)),
    );
    if (i >= 0) {
      search.setAttribute("aria-activedescendant", `c-location-opt-${i}`);
      list.children[i]?.scrollIntoView?.({ block: "nearest" });
    } else search.removeAttribute("aria-activedescendant");
  }

  function renderList(places) {
    results = places;
    active = -1;
    list.replaceChildren(
      ...(places.length
        ? places.map((p, i) =>
            h(
              "li",
              {
                id: `c-location-opt-${i}`,
                role: "option",
                "aria-selected": "false",
                class: "location-picker__option",
                // mousedown keeps focus in the input; click picks.
                onmousedown: (e) => e.preventDefault(),
                onclick: () => choose(i),
              },
              p.label,
            ),
          )
        : [
            h(
              "li",
              { class: "location-picker__empty", "aria-disabled": "true" },
              "No places found. Try another search or drop a pin.",
            ),
          ]),
    );
    list.hidden = false;
    search.setAttribute("aria-expanded", "true");
  }

  function choose(i) {
    const place = results[i];
    if (!place) return;
    search.value = place.label;
    closeList();
    setValue(place.lat, place.lng, { pan: true });
    onPick?.(place);
  }

  async function runSearch() {
    clearTimeout(timer);
    const q = search.value.trim();
    if (q.length < MIN_QUERY || !geocoder) return closeList();
    controller?.abort();
    const ctrl = new AbortController();
    controller = ctrl;
    search.setAttribute("aria-busy", "true");
    try {
      const places = await geocoder.search(q, { signal: ctrl.signal });
      if (ctrl !== controller || destroyed) return;
      showAlert("");
      renderList(places);
    } catch (e) {
      if (e?.name === "AbortError" || ctrl !== controller) return;
      closeList();
      showAlert(SEARCH_UNAVAILABLE);
    } finally {
      if (ctrl === controller) search.removeAttribute("aria-busy");
    }
  }

  search.addEventListener("input", () => {
    clearTimeout(timer);
    if (search.value.trim().length < MIN_QUERY) {
      controller?.abort();
      closeList();
      return;
    }
    timer = setTimeout(runSearch, debounceMs);
  });

  search.addEventListener("keydown", (e) => {
    const open = !list.hidden && results.length > 0;
    if (e.key === "ArrowDown" && open) {
      e.preventDefault();
      highlight((active + 1) % results.length);
    } else if (e.key === "ArrowUp" && open) {
      e.preventDefault();
      highlight(active <= 0 ? results.length - 1 : active - 1);
    } else if (e.key === "Enter") {
      // Never submit the whole form from the search box.
      e.preventDefault();
      if (open && active >= 0) choose(active);
      else void runSearch();
    } else if (e.key === "Escape" && !list.hidden) {
      e.preventDefault(); // close the list, not the dialog
      e.stopPropagation();
      closeList();
    }
  });

  search.addEventListener("blur", () => setTimeout(closeList, 150));

  // --- use my location (explicit opt-in only) ---
  locateBtn.addEventListener("click", async () => {
    showAlert("");
    locateBtn.disabled = true;
    try {
      const p = await geo.request();
      setValue(p.lat, p.lng, { pan: true });
    } catch (e) {
      showAlert(e?.message || "Could not get your location");
    } finally {
      locateBtn.disabled = false;
    }
  });

  return {
    element,
    ready,
    getValue,
    setValue,
    mode: () => mode,
    focusTarget: () => (mode === "search" ? search : mapEl),
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      controller?.abort();
      map?.remove?.();
      map = null;
      marker = null;
    },
  };
}
