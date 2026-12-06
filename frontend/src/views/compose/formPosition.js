/**
 * Fill the compose form's map position (its latitude and longitude boxes), from the
 * device's location ("Use my location") or from a suggested place.
 *
 * This lives with the compose view, not in coordinates.js, on purpose: coordinates.js
 * is part of the app's first download, and code that only the compose form uses must
 * load with the form (see build/bundleBudget.js).
 * @module views/compose/formPosition
 */

/** Digits after the decimal point kept when the form is filled with a position (about 10 cm). */
export const FORM_COORDINATE_DECIMAL_PLACES = 6;

/**
 * Write a position into the form's latitude and longitude boxes.
 * @param {HTMLFormElement} form - the compose form
 * @param {{lat: number, lng: number}} position - the position, in degrees
 * @returns {void}
 * @throws {TypeError} when lat or lng is not a number (fillDeviceLocation shows this
 *   as its failure; places are checked by usablePlaces before they get here)
 */
export function fillFormPosition(form, position) {
  form.elements.lat.value = position.lat.toFixed(
    FORM_COORDINATE_DECIMAL_PLACES,
  );
  form.elements.lng.value = position.lng.toFixed(
    FORM_COORDINATE_DECIMAL_PLACES,
  );
}
