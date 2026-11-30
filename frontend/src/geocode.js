/**
 * Place search for the location picker, backed by Photon (OpenStreetMap data).
 * Only the typed query and the fixed campus bias point are sent — never the user's GPS.
 * See docs/adr/0003-geocoding-provider.md.
 * @module geocode
 */

export const PHOTON_URL = "https://photon.komoot.io/api/";

/** UCSD campus center; results near it rank first. */
const CAMPUS = [32.8801, -117.234];

/**
 * @typedef {object} Place
 * @property {string} name short place name ("Geisel Library")
 * @property {string} address street address, may be ""
 * @property {number} lat
 * @property {number} lng
 * @property {string} label one-line text for the suggestion list
 */

/**
 * Pure: Photon GeoJSON feature → Place (null if it has no usable coordinates).
 * @param {{properties?: object, geometry?: {coordinates?: number[]}}} feature
 * @returns {Place|null}
 */
export function photonFeatureToPlace(feature) {
  const p = feature?.properties ?? {};
  const [lng, lat] = feature?.geometry?.coordinates ?? [];
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const street = [p.housenumber, p.street].filter(Boolean).join(" ");
  const region = [p.state, p.postcode].filter(Boolean).join(" ");
  const address = [street, p.city, region].filter(Boolean).join(", ");
  const name = p.name || street || p.city || "Unnamed place";
  const label = address && address !== name ? `${name} — ${address}` : name;
  return { name, address, lat, lng, label };
}

/**
 * Create a geocoder. Results are cached in memory per query to keep request volume low
 * (Photon's public instance is fair-use only).
 * @param {{fetchImpl?: typeof fetch, endpoint?: string, bias?: number[], limit?: number}} [opts]
 * @returns {{search(q: string, o?: {signal?: AbortSignal}): Promise<Place[]>}}
 */
export function createGeocoder({
  fetchImpl = (...a) => globalThis.fetch(...a),
  endpoint = PHOTON_URL,
  bias = CAMPUS,
  limit = 5,
} = {}) {
  /** @type {Map<string, Place[]>} */
  const cache = new Map();

  async function search(q, { signal } = {}) {
    const query = String(q || "").trim();
    if (!query) return [];
    const key = query.toLowerCase();
    if (cache.has(key)) return cache.get(key);
    const url = new URL(endpoint);
    url.search = new URLSearchParams({
      q: query,
      limit: String(limit),
      lat: String(bias[0]),
      lon: String(bias[1]),
      lang: "en",
    }).toString();
    let res;
    try {
      res = await fetchImpl(url.toString(), { signal });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      throw new Error("Search is unavailable");
    }
    if (!res.ok) throw new Error("Search is unavailable");
    let body;
    try {
      body = await res.json();
    } catch {
      throw new Error("Search is unavailable");
    }
    const places = (body?.features ?? [])
      .map(photonFeatureToPlace)
      .filter(Boolean);
    if (cache.size > 50) cache.delete(cache.keys().next().value);
    cache.set(key, places);
    return places;
  }

  return { search };
}
