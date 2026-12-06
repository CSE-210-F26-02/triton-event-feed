import { afterEach, describe, expect, it } from "vitest";
import {
  COMPOSE_FIELDS,
  COORDINATES_HINT_ID,
  buildForm,
  composeErrorId,
  composeFieldId,
  composeHintId,
  readForm,
} from "../src/views/compose/composeForm.js";
import { sampleEvent } from "./helpers.js";

afterEach(() => document.body.replaceChildren());

describe("compose element ids", () => {
  it("derives a field's input, hint and error ids from its name", () => {
    expect(composeFieldId("name")).toBe("compose-name");
    expect(composeHintId("description")).toBe("compose-description-hint");
    expect(composeErrorId("lat")).toBe("compose-lat-error");
    expect(COORDINATES_HINT_ID).toBe("compose-coordinates-hint");
  });
});

describe("buildForm", () => {
  it("gives every field an input with its id, an error slot and a label", () => {
    const form = buildForm(null);
    document.body.append(form);
    for (const fieldName of COMPOSE_FIELDS) {
      const input = form.elements[fieldName];
      expect(input.id).toBe(composeFieldId(fieldName));
      expect(
        form.querySelector(`#${composeErrorId(fieldName)}`),
      ).not.toBeNull();
      expect(form.querySelector(`label[for=${input.id}]`)).not.toBeNull();
      expect(input.getAttribute("aria-describedby")).toContain(
        composeErrorId(fieldName),
      );
    }
  });

  it("shows Delete only when editing", () => {
    expect(buildForm(null).querySelector("[data-action=delete]")).toBeNull();
    const editForm = buildForm(sampleEvent());
    expect(editForm.querySelector("[data-action=delete]")).not.toBeNull();
    expect(editForm.querySelector("[type=submit]").textContent).toBe(
      "Save changes",
    );
  });

  it("describes the Starts / Ends group by the time zone hint", () => {
    const form = buildForm(null);
    const timeGroup = form.querySelector("[role=group]");
    expect(timeGroup.getAttribute("aria-describedby")).toBe(
      composeHintId("timeZone"),
    );
  });
});

describe("readForm", () => {
  it("reads every field, and an empty string for a field the form lacks", () => {
    const form = buildForm(null);
    form.elements.name.value = "Study jam";
    const values = readForm(form);
    expect(Object.keys(values)).toEqual([...COMPOSE_FIELDS]);
    expect(values.name).toBe("Study jam");
    const emptyForm = document.createElement("form");
    expect(readForm(emptyForm)).toEqual(
      Object.fromEntries(COMPOSE_FIELDS.map((fieldName) => [fieldName, ""])),
    );
  });
});
