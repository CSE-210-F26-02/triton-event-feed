import { describe, expect, it } from "vitest";
import {
  FORM_COORDINATE_DECIMAL_PLACES,
  fillFormPosition,
} from "../src/views/compose/formPosition.js";

/**
 * A stand-in for the compose form: only the latitude and longitude boxes.
 * @returns {{elements: {lat: {value: string}, lng: {value: string}}}} - the form
 */
const formWithPositionBoxes = () => ({
  elements: { lat: { value: "" }, lng: { value: "" } },
});

describe("fillFormPosition", () => {
  it("writes the position with a fixed number of decimal places", () => {
    const composeForm = formWithPositionBoxes();
    fillFormPosition(composeForm, { lat: 32.88113934, lng: -117.2375 });
    expect(FORM_COORDINATE_DECIMAL_PLACES).toBe(6);
    expect(composeForm.elements.lat.value).toBe("32.881139");
    expect(composeForm.elements.lng.value).toBe("-117.237500");
  });

  it("throws on a position that is not numbers, leaving the caller to report it", () => {
    const composeForm = formWithPositionBoxes();
    expect(() =>
      fillFormPosition(composeForm, { lat: "32.88", lng: 1 }),
    ).toThrow(TypeError);
    expect(() => fillFormPosition(composeForm, {})).toThrow(TypeError);
  });
});
