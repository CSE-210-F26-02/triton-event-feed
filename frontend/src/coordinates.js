/**
 * Valid map coordinates: the one place the frontend defines their ranges. The backend's
 * twin is MIN_LATITUDE ... MAX_LONGITUDE in backend/models.py.
 * @module coordinates
 */

/** Latitudes run from the South Pole (-90) to the North Pole (90), in decimal degrees. */
export const LATITUDE_RANGE = Object.freeze({ min: -90, max: 90 });

/** Longitudes run west (-180) to east (180) of Greenwich, in decimal degrees. */
export const LONGITUDE_RANGE = Object.freeze({ min: -180, max: 180 });

/**
 * Tell whether a value is a finite number inside a range (ends included).
 * @param {unknown} value - the untrusted value to check
 * @param {{min: number, max: number}} range - LATITUDE_RANGE or LONGITUDE_RANGE
 * @returns {boolean} - true when min <= value <= max
 */
export const isWithinRange = (value, range) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= range.min &&
  value <= range.max;

/**
 * Tell whether a value is a valid latitude.
 * @param {unknown} value - the untrusted value to check
 * @returns {boolean} - true for a finite number from -90 to 90
 */
export const isLatitude = (value) => isWithinRange(value, LATITUDE_RANGE);

/**
 * Tell whether a value is a valid longitude.
 * @param {unknown} value - the untrusted value to check
 * @returns {boolean} - true for a finite number from -180 to 180
 */
export const isLongitude = (value) => isWithinRange(value, LONGITUDE_RANGE);
