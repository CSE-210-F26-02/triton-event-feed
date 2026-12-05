/**
 * The "New group" dialog (src/views/group/groupFormView.js, #17): building the form,
 * showing problems next to its fields, and saving the group with the current writer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GROUP_NSID } from "../src/lexicon/groupSchema.js";
import { GROUP_FORM_MESSAGES } from "../src/records/groupRecord.js";
import { SAVE_ERROR_MESSAGES } from "../src/records/eventPublisher.js";
import {
  GROUP_FORM_TEXT,
  buildGroupForm,
  createGroupFormView,
  readGroupForm,
  submitGroupForm,
} from "../src/views/group/groupFormView.js";

const GROUP_URI = "at://did:plc:abc/app.communitymap.group/3kgroup";

/** Let pending promises settle. */
const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/**
 * Open the dialog with a writer, and type into its fields.
 * @param {object|null} writer - what getWriter returns
 * @param {{name?: string, description?: string}} values - what to type
 * @param {object} [dependencies] - more dependencies (onCreated)
 * @returns {{view: object, form: HTMLFormElement}} - the open dialog and its form
 */
function openTyped(writer, values, dependencies = {}) {
  const view = createGroupFormView({
    getWriter: () => writer,
    ...dependencies,
  });
  view.open();
  const form = view.element.querySelector("form");
  for (const [fieldName, fieldValue] of Object.entries(values))
    form.elements[fieldName].value = fieldValue;
  return { view, form };
}

const statusOf = (form) => form.querySelector(".form-status");
const submit = (form) =>
  form.dispatchEvent(new Event("submit", { cancelable: true }));

describe("group form", () => {
  beforeEach(() => document.body.replaceChildren());

  it("builds a labelled name and description, with the example placeholder", () => {
    const form = buildGroupForm();
    expect(form.elements.name.placeholder).toBe(
      GROUP_FORM_TEXT.namePlaceholder,
    );
    expect(form.querySelector("label[for=group-form-name]").textContent).toBe(
      GROUP_FORM_TEXT.nameLabel,
    );
    expect(form.elements.description.tagName).toBe("TEXTAREA");
    expect(form.elements.name.getAttribute("aria-describedby")).toBe(
      "group-form-name-error",
    );
    expect(readGroupForm(form)).toEqual({ name: "", description: "" });
  });

  it("opens once in a dialog labelled by its heading, focused on the name", () => {
    const view = createGroupFormView({ getWriter: () => null });
    view.open();
    const form = view.element.querySelector("form");
    form.elements.name.value = "draft";
    view.open(); // a second click must not wipe what was typed
    expect(view.element.querySelector("form").elements.name.value).toBe(
      "draft",
    );
    expect(view.element.querySelector("h2").textContent).toBe(
      GROUP_FORM_TEXT.title,
    );
    expect(document.activeElement).toBe(form.elements.name);
  });

  it("saves the group and reports it once saved", async () => {
    const writer = {
      createGroup: vi.fn(async () => ({ uri: GROUP_URI, cid: "bafygroup" })),
    };
    const onCreated = vi.fn();
    const { view, form } = openTyped(
      writer,
      { name: " UCSD Hiking Club ", description: "Weekly hikes." },
      { onCreated },
    );
    submit(form);
    await flush();
    const [record] = writer.createGroup.mock.calls[0];
    expect(record).toMatchObject({
      $type: GROUP_NSID,
      name: "UCSD Hiking Club",
      description: "Weekly hikes.",
    });
    expect(onCreated).toHaveBeenCalledWith({
      uri: GROUP_URI,
      cid: "bafygroup",
      record,
    });
    expect(view.element.open).toBe(false);
  });

  it("shows a missing name next to the field and saves nothing", async () => {
    const writer = { createGroup: vi.fn() };
    const { form } = openTyped(writer, { name: "   " });
    await submitGroupForm(
      { dialog: form.parentElement, getWriter: () => writer },
      form,
    );
    expect(form.querySelector("#group-form-name-error").textContent).toBe(
      GROUP_FORM_MESSAGES.nameRequired,
    );
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(form.elements.name);
    expect(writer.createGroup).not.toHaveBeenCalled();
  });

  it("asks to log in when nobody can write", async () => {
    const { form } = openTyped(null, { name: "Hikers" });
    submit(form);
    await flush();
    expect(statusOf(form).textContent).toBe(GROUP_FORM_TEXT.loginRequired);
    expect(statusOf(form).getAttribute("role")).toBe("alert");
  });

  it("shows a failed save, keeps the typed values, and re-enables Create", async () => {
    const writer = {
      createGroup: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    };
    const { view, form } = openTyped(writer, { name: "Hikers" });
    submit(form);
    await flush();
    expect(statusOf(form).textContent).toBe(SAVE_ERROR_MESSAGES.networkError);
    expect(form.elements.name.value).toBe("Hikers");
    expect(form.querySelector("[type=submit]").disabled).toBe(false);
    expect(view.element.open).toBe(true);
  });

  it("shows the lexicon's problem when the form's own checks let one through", async () => {
    const writer = { createGroup: vi.fn() };
    // A record the lexicon refuses (a bad createdAt) is caught before saving.
    const { form } = openTyped(writer, { name: "Hikers" });
    vi.spyOn(Date.prototype, "toISOString").mockReturnValueOnce("not a date");
    submit(form);
    await flush();
    vi.restoreAllMocks();
    expect(statusOf(form).textContent).toMatch(/createdAt/);
    expect(writer.createGroup).not.toHaveBeenCalled();
  });

  it("closes on Cancel", () => {
    const { view, form } = openTyped(null, {});
    form.querySelector("[data-action=cancel]").click();
    expect(view.element.open).toBe(false);
  });

  it("refuses to be built without a getWriter function", () => {
    expect(() => createGroupFormView({})).toThrow(TypeError);
  });
});
