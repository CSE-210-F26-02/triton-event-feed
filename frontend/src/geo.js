/**
 * Opt-in geolocation. The position lives only in memory and is never sent anywhere.
 * @module geo
 */

/**
 * Create the opt-in location helper. Nothing is requested until `request()` is called.
 * @param {{geolocation?: Geolocation|null, timeoutMs?: number}} [options] - the
 *   browser's geolocation API (injected for tests; null when unsupported) and how long
 *   to wait for a position
 * @returns {{readonly supported: boolean, readonly position: {lat: number, lng: number}|null,
 *   request(): Promise<{lat: number, lng: number}>}} - the helper
 */
export function createGeo({
  geolocation = globalThis.navigator?.geolocation ?? null,
  timeoutMs = 10000,
} = {}) {
  /** @type {{lat: number, lng: number}|null} */
  let position = null;

  return {
    /**
     * Whether the browser supports geolocation.
     * @returns {boolean} - true when a position can be requested
     */
    get supported() {
      return Boolean(geolocation);
    },
    /**
     * The last known position, kept in memory only.
     * @returns {{lat: number, lng: number}|null} - the position, or null before one is known
     */
    get position() {
      return position;
    },
    /**
     * Ask the browser for the current position. Call only from a user gesture.
     * @returns {Promise<{lat: number, lng: number}>} - the position, in decimal degrees
     */
    request() {
      if (!geolocation)
        return Promise.reject(
          new Error("Location is not available on this device"),
        );
      return new Promise((resolve, reject) => {
        geolocation.getCurrentPosition(
          (browserPosition) => {
            position = {
              lat: browserPosition.coords.latitude,
              lng: browserPosition.coords.longitude,
            };
            resolve(position);
          },
          (error) =>
            reject(new Error(error?.message || "Could not get your location")),
          { enableHighAccuracy: false, maximumAge: 60000, timeout: timeoutMs },
        );
      });
    },
    /** Forget the position. */
    clear() {
      position = null;
    },
  };
}
