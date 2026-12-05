import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOT_EVENT_AUTHOR_MESSAGES } from "../src/records/eventOwnership.js";
import { saveErrorMessage } from "../src/records/eventPublisher.js";
import { validateEventRecord } from "../src/records/eventRecordValidation.js";
import { validateEvent } from "../src/lexicon/validateEvent.js";
import { buildEventRecord } from "../src/records/eventRecord.js";
import {
  isoToLocalInput,
  localInputToIso,
} from "../src/events/eventTimeZones.js";
import {
  COMPOSE_FIELD_AUTOCOMPLETE,
  NO_GROUP_LABEL,
  buildForm,
  describeDescriptionLength,
  fillGroupChoices,
  readForm,
  readGroupReference,
} from "../src/views/compose/composeForm.js";
import {
  TIME_MESSAGES,
  validateForm,
} from "../src/views/compose/composeValidation.js";
import { showErrors } from "../src/views/compose/composeLiveValidation.js";
import {
  createComposeView,
  fillDeviceLocation,
  loadGroupChoices,
} from "../src/views/compose/composeView.js";
import { COMPOSE_MESSAGES } from "../src/views/compose/composeStatus.js";
import { sampleEvent } from "./helpers.js";

/**
 * The clock the tests run at: December 1, 2026, 12:00 PM Pacific. Only Date is faked
 * (timers stay real), so "tomorrow" and the daylight saving offset never drift.
 */
const FIXED_NOW = new Date("2026-12-01T20:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
});
afterEach(() => {
  vi.useRealTimers();
  // Each test builds a fresh form with the same ids; leftovers would shadow them.
  document.body.replaceChildren();
});

/** Tomorrow 6–8 PM Pacific, as typed into the form. */
const valid = {
  name: "Study jam",
  description: "",
  startsAt: "2026-12-02T18:00",
  endsAt: "2026-12-02T20:00",
  locationName: "Geisel",
  address: "",
  lat: "32.8812",
  lng: "-117.2375",
  tags: "#Study, quiet, study",
  hashtag: "",
};

/** The account that wrote sampleEvent() (its authorDid and the DID in its URI). */
const AUTHOR_DID = "did:plc:abc";

/**
 * Submit the open compose form as a click on its submit button would.
 * @param {{element: HTMLDialogElement}} view - the compose view
 * @returns {void}
 */
const submitOpenForm = (view) =>
  view.element
    .querySelector("form")
    .dispatchEvent(new Event("submit", { cancelable: true }));

/** A group link, as an edited event already has one. */
const GROUP = Object.freeze({
  uri: "at://did:plc:abc/app.communitymap.group/triton-eats",
  cid: "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy",
});

describe("compose validation", () => {
  it("accepts a valid form and converts datetime-local to ISO", () => {
    const { record, errors } = validateForm(valid);
    expect(errors).toEqual({});
    // What the form accepts, the lexicon accepts (the backend checks the same rules).
    expect(validateEvent(record)).toEqual({ ok: true });
    expect(
      validateEvent(
        validateForm(valid, {
          createdAt: "2026-11-01T00:00:00.000Z",
          group: GROUP,
        }).record,
      ),
    ).toEqual({ ok: true });
    // 6 PM Pacific (UTC-8 in December) is 2 AM UTC the next day.
    expect(record.startsAt).toBe("2026-12-03T02:00:00.000Z");
    expect(record.tags).toEqual(["study", "quiet"]);
  });

  it("requires name, times and location name", () => {
    const { errors } = validateForm({
      ...valid,
      name: " ",
      startsAt: "",
      endsAt: "",
      locationName: "",
    });
    expect(Object.keys(errors).sort()).toEqual([
      "endsAt",
      "locationName",
      "name",
      "startsAt",
    ]);
  });

  it("rejects endsAt at or before startsAt (the lexicon requires end after start)", () => {
    expect(
      validateForm({ ...valid, endsAt: "2026-12-02T17:59" }).errors.endsAt,
    ).toMatch(/after start/);
    expect(
      validateForm({ ...valid, endsAt: valid.startsAt }).errors.endsAt,
    ).toBe("End must be after start.");
  });

  it("rejects a past start for new events and allows editing an existing start", () => {
    const startsAt = new Date(Date.now() - 3_600_000).toISOString();
    const values = { ...valid, startsAt: isoToLocalInput(startsAt) };
    expect(validateForm(values).errors.startsAt).toBe(
      TIME_MESSAGES.startInPast,
    );
    expect(validateForm(values, { startsAt }).errors.startsAt).toBeUndefined();
  });

  it("checks the past-start rule against the time it is given", () => {
    const afterTheStart = Date.parse("2026-12-03T03:00:00Z");
    expect(validateForm(valid, {}, afterTheStart).errors.startsAt).toBe(
      TIME_MESSAGES.startInPast,
    );
  });

  it("rejects a time zone the form does not offer", () => {
    const { errors, record } = validateForm({
      ...valid,
      timeZone: "Europe/London",
    });
    expect(errors.timeZone).toBe(TIME_MESSAGES.invalidTimeZone);
    expect(record.startsAt).toBe("");
  });

  it("reads the times in the chosen zone, never saving the zone in the record", () => {
    const { record, errors } = validateForm({
      ...valid,
      timeZone: "America/New_York",
    });
    expect(errors).toEqual({});
    expect(record.startsAt).toBe("2026-12-02T23:00:00.000Z");
    expect(record).not.toHaveProperty("timeZone");
  });

  it("validates skipped times and preserves an existing event's repeated hour", () => {
    const timeZone = "America/New_York";
    expect(
      validateForm({ ...valid, timeZone, startsAt: "2027-03-14T02:30" }).errors
        .startsAt,
    ).toBe(TIME_MESSAGES.nonexistentTime);
    const values = {
      ...valid,
      timeZone,
      startsAt: "2027-11-07T01:30",
      endsAt: "2027-11-07T03:30",
    };
    expect(validateForm(values).record.startsAt).toBe(
      "2027-11-07T05:30:00.000Z",
    );
    const startsAt = "2027-11-07T06:30:00.000Z";
    expect(validateForm(values, { startsAt }).record.startsAt).toBe(startsAt);
  });

  it("enforces lexicon lengths and the 10-tag limit", () => {
    const tags = Array.from(
      { length: 11 },
      (_unusedValue, index) => `t${index}`,
    ).join(",");
    const { errors } = validateForm({
      ...valid,
      name: "x".repeat(101),
      description: "d".repeat(3001),
      tags,
      address: "a".repeat(301),
      locationName: "p".repeat(101),
    });
    expect(Object.keys(errors).sort()).toEqual([
      "address",
      "description",
      "locationName",
      "name",
      "tags",
    ]);
    expect(
      validateForm({ ...valid, tags: "x".repeat(33) }).errors.tags,
    ).toMatch(/32/);
    // Limits count characters as a person sees them: one emoji is 1.
    const record = (name) =>
      buildEventRecord({
        ...valid,
        name,
        startsAt: "2026-12-02T18:00:00.000Z",
        endsAt: "2026-12-02T20:00:00.000Z",
      });
    expect(validateEventRecord(record("🌮".repeat(100)))).toEqual({});
    expect(validateEventRecord(record("🌮".repeat(101))).name).toMatch(/100/);
  });

  it("requires map coordinates, in range", () => {
    for (const missing of [
      { lat: "", lng: "" },
      { lat: "32.88", lng: "" },
      { lat: "", lng: "-117.23" },
    ])
      expect(validateForm({ ...valid, ...missing }).errors.lat).toMatch(
        /map position/,
      );
    expect(validateForm({ ...valid, lat: "91", lng: "0" }).errors.lat).toMatch(
      /Latitude/,
    );
    expect(
      validateForm({ ...valid, lat: "abc", lng: "0" }).errors.lat,
    ).toBeDefined();
    expect(
      validateForm({ ...valid, lat: "32.88", lng: "-117.23" }).errors,
    ).toEqual({});
  });

  it("validates the hashtag", () => {
    expect(
      validateForm({ ...valid, hashtag: "two words" }).errors.hashtag,
    ).toBeDefined();
    expect(validateForm({ ...valid, hashtag: "#ok" }).errors).toEqual({});
  });

  it("round-trips ISO <-> datetime-local", () => {
    const isoDateTime = new Date(2026, 10, 12, 18, 30).toISOString();
    expect(localInputToIso(isoToLocalInput(isoDateTime))).toBe(isoDateTime);
    expect(localInputToIso("")).toBe("");
  });

  it("offers three US time zones with Pacific Time selected by default", () => {
    const select = buildForm(null).elements.timeZone;
    expect([...select.options].map(({ value }) => value)).toEqual([
      "America/Los_Angeles",
      "America/Chicago",
      "America/New_York",
    ]);
    expect(select.value).toBe("America/Los_Angeles");
    expect(select.getAttribute("aria-describedby")).toBe(
      "compose-timeZone-hint compose-timeZone-error",
    );
  });

  it("counts description characters the way the lexicon does", () => {
    expect(describeDescriptionLength("🎉 ")).toBe("1 / 3000 characters");
    expect(describeDescriptionLength(undefined)).toBe("0 / 3000 characters");
    const form = buildForm(sampleEvent({ description: "Tacos" }));
    expect(form.querySelector("#compose-description-hint").textContent).toBe(
      "5 / 3000 characters",
    );
  });

  it("announces every error in the hidden status line, without moving focus when asked", () => {
    const form = buildForm(null);
    document.body.replaceChildren(form);
    showErrors(
      form,
      { name: "Name is required.", endsAt: "End must be after start." },
      { focusFirstInvalid: false },
    );
    expect(form.querySelector("[data-validation-status]").textContent).toBe(
      "Name is required. End must be after start.",
    );
    expect(document.activeElement).not.toBe(form.elements.name);
  });

  it("marks invalid fields accessibly and focuses the first", () => {
    const form = buildForm(null);
    document.body.replaceChildren(form);
    const { errors } = validateForm(readForm(form));
    showErrors(form, errors);
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("true");
    expect(form.elements.name.getAttribute("aria-describedby")).toBe(
      "compose-name-error",
    );
    expect(form.querySelector("#compose-name-error").textContent).toMatch(
      /required/,
    );
    expect(document.activeElement).toBe(form.elements.name);
  });

  it("prefills when editing", () => {
    const form = buildForm(sampleEvent());
    expect(readForm(form)).toMatchObject({
      name: "Taco Tuesday",
      locationName: "Price Center",
      lat: "32.8797",
      tags: "food, free",
    });
    // The group choice starts on the event's group, labelled with its record key
    // while the AppView has given no name.
    expect(form.elements.group.value).toBe(sampleEvent().group.uri);
    expect(form.elements.group.selectedOptions[0].textContent).toBe(
      "triton-eats",
    );
    expect(readGroupReference(form)).toEqual(sampleEvent().group);
  });

  it("puts the map-position hint under both coordinate boxes, so they line up", () => {
    const form = buildForm(null);
    const latitudeField = form.elements.lat.closest(".field");
    const longitudeField = form.elements.lng.closest(".field");
    // Neither field has a hint of its own above its input.
    expect(latitudeField.querySelector(".hint")).toBeNull();
    expect(longitudeField.querySelector(".hint")).toBeNull();
    const hint = form.querySelector("#compose-coordinates-hint");
    expect(hint.textContent).toMatch(/Needed for the map/);
    expect(hint.previousElementSibling).toBe(latitudeField.parentElement);
    // Screen readers still hear the hint on both inputs, before their error.
    for (const coordinateInput of [form.elements.lat, form.elements.lng])
      expect(coordinateInput.getAttribute("aria-describedby")).toBe(
        `compose-coordinates-hint compose-${coordinateInput.name}-error`,
      );
  });

  it("turns autofill off on every field (they describe the event, not the user)", () => {
    for (const event of [null, sampleEvent()]) {
      const fields = [...buildForm(event).querySelectorAll("input, textarea")];
      expect(fields.length).toBeGreaterThan(0);
      for (const input of fields)
        expect(input.getAttribute("autocomplete"), input.name).toBe(
          COMPOSE_FIELD_AUTOCOMPLETE,
        );
    }
  });
});

describe("compose group choice", () => {
  const OWN_GROUP = Object.freeze({
    uri: "at://did:plc:abc/app.communitymap.group/hikers",
    cid: "bafyhikers",
    name: "UCSD Hiking Club",
  });
  const optionLabels = (form) =>
    [...form.elements.group.options].map((option) => option.textContent);

  it("offers only None for a new event until the user's groups have loaded", () => {
    const form = buildForm(null);
    expect(optionLabels(form)).toEqual([NO_GROUP_LABEL]);
    expect(readForm(form).group).toBe("");
    expect(readGroupReference(form)).toBeNull();
  });

  it("labels the current group with the AppView's group name", () => {
    const form = buildForm(sampleEvent({ groupName: "Triton Eats" }));
    expect(form.elements.group.selectedOptions[0].textContent).toBe(
      "Triton Eats",
    );
  });

  it("leaves out a group link without a CID (it could not be saved)", () => {
    const form = buildForm(
      sampleEvent({ group: { uri: sampleEvent().group.uri } }),
    );
    expect(optionLabels(form)).toEqual([NO_GROUP_LABEL]);
  });

  it("fills in the user's groups and keeps a chosen group that is not one of them", () => {
    const form = buildForm(sampleEvent({ groupName: "Triton Eats" }));
    fillGroupChoices(form, [OWN_GROUP, null, { name: "no uri" }]);
    expect(optionLabels(form)).toEqual([
      NO_GROUP_LABEL,
      "UCSD Hiking Club",
      "Triton Eats",
    ]);
    expect(readGroupReference(form)).toEqual(sampleEvent().group);
    form.elements.group.value = OWN_GROUP.uri;
    expect(readGroupReference(form)).toEqual({
      uri: OWN_GROUP.uri,
      cid: OWN_GROUP.cid,
    });
  });

  it("keeps None chosen and lists each own group once", () => {
    const form = buildForm(null);
    fillGroupChoices(form, [OWN_GROUP]);
    fillGroupChoices(form, [OWN_GROUP]);
    expect(optionLabels(form)).toEqual([NO_GROUP_LABEL, "UCSD Hiking Club"]);
    expect(form.elements.group.value).toBe("");
  });

  it("does nothing for a form without a group choice", () => {
    const form = document.createElement("form");
    expect(() => fillGroupChoices(form, [OWN_GROUP])).not.toThrow();
  });

  it("loads the writer's groups, and keeps the form usable when that fails", async () => {
    const form = buildForm(null);
    const writer = { did: "did:plc:abc" };
    await loadGroupChoices(
      { getWriter: () => writer, listOwnGroups: async () => [OWN_GROUP] },
      form,
    );
    expect(optionLabels(form)).toEqual([NO_GROUP_LABEL, "UCSD Hiking Club"]);
    const failingForm = buildForm(null);
    await loadGroupChoices(
      {
        getWriter: () => writer,
        listOwnGroups: async () => {
          throw new Error("offline");
        },
      },
      failingForm,
    );
    expect(optionLabels(failingForm)).toEqual([NO_GROUP_LABEL]);
  });

  it("skips loading without a writer, a loader or a list", async () => {
    const listOwnGroups = vi.fn(async () => "not a list");
    const form = buildForm(null);
    await loadGroupChoices({ getWriter: () => null, listOwnGroups }, form);
    expect(listOwnGroups).not.toHaveBeenCalled();
    await loadGroupChoices({ getWriter: () => ({ did: "did:plc:abc" }) }, form);
    await loadGroupChoices(
      { getWriter: () => ({ did: "did:plc:abc" }), listOwnGroups },
      form,
    );
    expect(optionLabels(form)).toEqual([NO_GROUP_LABEL]);
  });
});

describe("compose submit", () => {
  const fillForm = (form, values) => {
    for (const [fieldName, fieldValue] of Object.entries(values))
      form.elements[fieldName].value = fieldValue;
  };
  const flush = () =>
    new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

  const openFilled = (writer, opts = {}) => {
    const view = createComposeView({ getWriter: () => writer, ...opts });
    view.open();
    const form = view.element.querySelector("form");
    fillForm(form, valid);
    return { view, form };
  };
  const submitForm = (form) =>
    form.dispatchEvent(new Event("submit", { cancelable: true }));

  const typeInto = (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("updates the counter, announces the time error and blocks invalid times", () => {
    const view = createComposeView({ getWriter: () => null });
    view.open();
    const form = view.element.querySelector("form");
    fillForm(form, { ...valid, endsAt: valid.startsAt });
    typeInto(form.elements.description, "🎉");
    typeInto(form.elements.endsAt, valid.startsAt);
    const button = form.querySelector("[type=submit]");
    expect(button.disabled).toBe(true);
    expect(form.querySelector("#compose-description-hint").textContent).toBe(
      "1 / 3000 characters",
    );
    expect(form.querySelector("[data-validation-status]").textContent).toBe(
      "End must be after start.",
    );
    expect(form.elements.endsAt.getAttribute("aria-invalid")).toBe("true");
    typeInto(form.elements.endsAt, valid.endsAt);
    expect(button.disabled).toBe(false);
    expect(form.elements.endsAt.getAttribute("aria-invalid")).toBe("false");
    view.element.remove();
  });

  it("only flags an untouched empty field once the user has left it", () => {
    const view = createComposeView({ getWriter: () => null });
    view.open();
    const form = view.element.querySelector("form");
    typeInto(form.elements.description, "x");
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("false");
    form.elements.name.dispatchEvent(new Event("focusout", { bubbles: true }));
    expect(form.querySelector("#compose-name-error").textContent).toBe(
      "Name is required.",
    );
    view.element.remove();
  });

  it("keeps an unsaved draft when the user cancels the discard warning", () => {
    const confirmImpl = vi
      .fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const view = createComposeView({ getWriter: () => null, confirmImpl });
    view.open();
    const form = view.element.querySelector("form");
    form.elements.name.value = "My draft";
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const cancel = form.querySelector("[data-action=cancel]");
    cancel.click();
    expect(confirmImpl).toHaveBeenCalledWith("Discard unsaved changes?");
    expect(view.element.open).toBe(true);
    expect(form.elements.name.value).toBe("My draft");
    cancel.click();
    expect(view.element.open).toBe(false);
    view.element.remove();
  });

  it("closes an untouched form without asking, and ignores a second open", () => {
    const confirmImpl = vi.fn();
    const view = createComposeView({ getWriter: () => null, confirmImpl });
    view.open();
    const form = view.element.querySelector("form");
    form.elements.name.value = "Draft";
    view.open();
    expect(view.element.querySelector("form")).toBe(form);
    form.elements.name.value = "";
    form.querySelector("[data-action=cancel]").click();
    expect(confirmImpl).not.toHaveBeenCalled();
    expect(view.element.open).toBe(false);
    view.element.remove();
  });

  it("closes without the discard warning once the event is saved", async () => {
    const confirmImpl = vi.fn();
    const writer = { createEvent: vi.fn(async () => ({ uri: "at://d/e/r1" })) };
    const { view, form } = openFilled(writer, { confirmImpl });
    submitForm(form);
    await flush();
    expect(view.element.open).toBe(false);
    expect(confirmImpl).not.toHaveBeenCalled();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    view.element.remove();
  });

  it("creates the event, then a listener for the hashtag", async () => {
    const writer = {
      createEvent: vi.fn(async () => ({
        uri: "at://d/app.communitymap.event/r1",
      })),
      createListener: vi.fn(async () => ({})),
    };
    const onSaved = vi.fn();
    const view = createComposeView({ getWriter: () => writer, onSaved });
    view.open();
    const form = view.element.querySelector("form");
    fillForm(form, { ...valid, hashtag: "#StudyJam" });
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(writer.createEvent.mock.calls[0][0]).toMatchObject({
      name: "Study jam",
      location: { name: "Geisel" },
    });
    expect(writer.createListener).toHaveBeenCalledWith(
      "at://d/app.communitymap.event/r1",
      "#StudyJam",
    );
    expect(onSaved).toHaveBeenCalled();
  });

  it("edits with putRecord rkey and preserves createdAt", async () => {
    const writer = {
      did: AUTHOR_DID,
      updateEvent: vi.fn(async () => ({ uri: "u" })),
      createListener: vi.fn(),
    };
    const view = createComposeView({ getWriter: () => writer });
    const event = sampleEvent({ createdAt: "2026-11-01T00:00:00.000Z" });
    view.open(event);
    view.element
      .querySelector("form")
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    const [recordKey, record] = writer.updateEvent.mock.calls[0];
    expect(recordKey).toBe("3kabc");
    expect(record.createdAt).toBe("2026-11-01T00:00:00.000Z");
    expect(record.group).toEqual(event.group); // the group link survives the edit
    expect(writer.createListener).not.toHaveBeenCalled();
  });

  it("saves the group chosen from the user's own groups, and none for None", async () => {
    const writer = {
      did: AUTHOR_DID,
      createEvent: vi.fn(async () => ({
        uri: "at://d/app.communitymap.event/r1",
      })),
      createListener: vi.fn(),
    };
    const listOwnGroups = vi.fn(async () => [
      { ...GROUP, name: "Triton Eats" },
    ]);
    const { view, form } = openFilled(writer, { listOwnGroups });
    await flush();
    expect(listOwnGroups).toHaveBeenCalledWith(AUTHOR_DID);
    form.elements.group.value = GROUP.uri;
    submitOpenForm(view);
    await flush();
    expect(writer.createEvent.mock.calls[0][0].group).toEqual(GROUP);
  });

  it("saves no group when None is chosen", async () => {
    const writer = {
      did: AUTHOR_DID,
      createEvent: vi.fn(async () => ({
        uri: "at://d/app.communitymap.event/r1",
      })),
      createListener: vi.fn(),
    };
    const { view } = openFilled(writer);
    submitOpenForm(view);
    await flush();
    expect(writer.createEvent.mock.calls[0][0]).not.toHaveProperty("group");
  });

  it("does not edit an event after the logged-in account changed", async () => {
    const writer = { did: "did:plc:someone-else", updateEvent: vi.fn() };
    const view = createComposeView({ getWriter: () => writer });
    view.open(sampleEvent());
    submitOpenForm(view);
    await flush();
    expect(writer.updateEvent).not.toHaveBeenCalled();
    const status = view.element.querySelector(".form-status");
    expect(status.textContent).toBe(NOT_EVENT_AUTHOR_MESSAGES.edit);
    expect(status.getAttribute("role")).toBe("alert");
    expect(view.element.querySelector("[data-action=retry]")).toBeNull();
  });

  it("does not edit when the event's author differs from its URI", async () => {
    const writer = { did: AUTHOR_DID, updateEvent: vi.fn() };
    const view = createComposeView({ getWriter: () => writer });
    view.open(sampleEvent({ authorDid: "did:plc:someone-else" }));
    submitOpenForm(view);
    await flush();
    expect(writer.updateEvent).not.toHaveBeenCalled();
  });

  it("does not submit invalid forms", async () => {
    const writer = { createEvent: vi.fn() };
    const view = createComposeView({ getWriter: () => writer });
    view.open();
    view.element
      .querySelector("form")
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(writer.createEvent).not.toHaveBeenCalled();
  });

  it("passes the uri, record and isNew to onSaved (for optimistic UI + redirect)", async () => {
    const writer = {
      createEvent: vi.fn(async () => ({ uri: "at://d/e/r1", cid: "c1" })),
    };
    const onSaved = vi.fn();
    const { form } = openFilled(writer, { onSaved });
    submitForm(form);
    await flush();
    expect(onSaved).toHaveBeenCalledWith({
      uri: "at://d/e/r1",
      cid: "c1",
      isNew: true,
      record: expect.objectContaining({ name: "Study jam" }),
    });
  });

  it("on network failure keeps the input, shows an alert and retries successfully", async () => {
    const writer = {
      createEvent: vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce({ uri: "at://d/e/r1" }),
    };
    const onSaved = vi.fn();
    const { form } = openFilled(writer, { onSaved });
    submitForm(form);
    await flush();
    const status = form.querySelector(".form-status");
    expect(status.getAttribute("role")).toBe("alert");
    expect(status.textContent).toMatch(/Network error/);
    expect(readForm(form)).toMatchObject({ name: "Study jam" });
    expect(onSaved).not.toHaveBeenCalled();

    form.querySelector("[data-action=retry]").click();
    await flush();
    expect(writer.createEvent).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(form.querySelector("[data-action=retry]")).toBeNull();
  });

  it("ignores a second submit while the first is in flight (no duplicate event)", async () => {
    const writer = { createEvent: vi.fn(async () => ({ uri: "at://d/e/r1" })) };
    const { form } = openFilled(writer);
    submitForm(form);
    submitForm(form);
    await flush();
    expect(writer.createEvent).toHaveBeenCalledTimes(1);
  });

  it("shows a loading state while posting and restores it afterwards", async () => {
    let finishWrite;
    const writer = {
      createEvent: vi.fn(
        () => new Promise((resolveWrite) => (finishWrite = resolveWrite)),
      ),
    };
    const { form } = openFilled(writer);
    const submitButton = form.querySelector("[type=submit]");
    submitForm(form);
    expect(submitButton.disabled).toBe(true);
    expect(submitButton.textContent).toBe("Posting…");
    expect(form.getAttribute("aria-busy")).toBe("true");
    finishWrite({ uri: "at://d/e/r1" });
    await flush();
    expect(submitButton.disabled).toBe(false);
    expect(submitButton.textContent).toBe("Create event");
    expect(form.hasAttribute("aria-busy")).toBe(false);
  });

  it("retrying after a listener failure does not create the event twice", async () => {
    const writer = {
      createEvent: vi.fn(async () => ({ uri: "at://d/e/r1" })),
      createListener: vi
        .fn()
        .mockRejectedValueOnce(new Error("boom"))
        .mockResolvedValueOnce({}),
    };
    const onSaved = vi.fn();
    const { form } = openFilled(writer, { onSaved });
    form.elements.hashtag.value = "#jam";
    submitForm(form);
    await flush();
    expect(form.querySelector(".form-status").textContent).toBe(
      "Could not save: boom",
    );
    form.querySelector("[data-action=retry]").click();
    await flush();
    expect(writer.createEvent).toHaveBeenCalledTimes(1);
    expect(writer.createListener).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("maps errors to user-facing messages", () => {
    const xrpc = (error) =>
      Object.assign(new Error(error), { name: "XrpcError", error });
    expect(saveErrorMessage(xrpc("ExpiredToken"))).toMatch(/session expired/);
    expect(saveErrorMessage(xrpc("InvalidToken"))).toMatch(/session expired/);
    expect(saveErrorMessage(new TypeError("Failed to fetch"))).toMatch(
      /Network error/,
    );
    expect(saveErrorMessage(xrpc("InvalidRecord"))).toBe(
      "Could not save: InvalidRecord",
    );
  });

  it("confirms deletion in the page and allows cancelling", async () => {
    const writer = { did: AUTHOR_DID, deleteEvent: vi.fn(async () => ({})) };
    const onDeleted = vi.fn();
    const confirmImpl = vi.fn();
    const view = createComposeView({
      getWriter: () => writer,
      onDeleted,
      confirmImpl,
    });
    view.open(sampleEvent());
    const form = view.element.querySelector("form");
    const deleteButton = form.querySelector("[data-action=delete]");
    const panel = form.querySelector(".delete-confirm");
    expect(panel.hidden).toBe(true);

    deleteButton.click();
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("This cannot be undone.");
    form.querySelector("[data-action=cancel-delete]").click();
    expect(panel.hidden).toBe(true);
    expect(writer.deleteEvent).not.toHaveBeenCalled();

    deleteButton.click();
    form.querySelector("[data-action=confirm-delete]").click();
    await flush();
    expect(writer.deleteEvent).toHaveBeenCalledWith("3kabc");
    expect(onDeleted).toHaveBeenCalledWith(sampleEvent().uri);
    expect(confirmImpl).not.toHaveBeenCalled(); // no browser confirm() box
  });

  it("remove() deletes the author's event (the detail view confirms first)", async () => {
    const writer = { did: AUTHOR_DID, deleteEvent: vi.fn(async () => ({})) };
    const onDeleted = vi.fn();
    const view = createComposeView({ getWriter: () => writer, onDeleted });
    await view.remove(sampleEvent());
    expect(writer.deleteEvent).toHaveBeenCalledWith("3kabc");
    expect(onDeleted).toHaveBeenCalledWith(sampleEvent().uri);
  });

  it("remove() refuses someone else's event with a toast", async () => {
    const writer = { did: "did:plc:someone-else", deleteEvent: vi.fn() };
    const toast = vi.fn();
    const view = createComposeView({ getWriter: () => writer, toast });
    await view.remove(sampleEvent());
    expect(writer.deleteEvent).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(NOT_EVENT_AUTHOR_MESSAGES.delete, {
      kind: "error",
    });
  });

  it("remove() does nothing while logged out", async () => {
    const toast = vi.fn();
    const view = createComposeView({ getWriter: () => null, toast });
    await view.remove(sampleEvent());
    expect(toast).not.toHaveBeenCalled();
  });

  it("toasts a failed delete", async () => {
    const writer = {
      did: AUTHOR_DID,
      deleteEvent: vi.fn(async () => {
        throw new Error("PDS unavailable");
      }),
    };
    const toast = vi.fn();
    const view = createComposeView({ getWriter: () => writer, toast });
    await view.remove(sampleEvent());
    expect(toast).toHaveBeenCalledWith("Could not delete: PDS unavailable", {
      kind: "error",
    });
  });
});

describe("compose dialog actions", () => {
  it("titles the dialog for creating and for editing", () => {
    const createView = createComposeView({ getWriter: () => null });
    createView.open();
    expect(createView.element.querySelector("#compose-title").textContent).toBe(
      "Create event",
    );
    expect(createView.element.getAttribute("aria-labelledby")).toBe(
      "compose-title",
    );
    document.body.replaceChildren();
    const editView = createComposeView({ getWriter: () => null });
    editView.open(sampleEvent());
    expect(editView.element.querySelector("#compose-title").textContent).toBe(
      "Edit event",
    );
  });

  it("asks to log in when a valid form is submitted while logged out", async () => {
    const view = createComposeView({ getWriter: () => null });
    view.open();
    const form = view.element.querySelector("form");
    for (const [fieldName, fieldValue] of Object.entries(valid))
      form.elements[fieldName].value = fieldValue;
    submitOpenForm(view);
    await new Promise((resolveFlush) => setTimeout(resolveFlush, 0));
    const status = form.querySelector(".form-status");
    expect(status.textContent).toBe(COMPOSE_MESSAGES.loginRequired);
    expect(status.getAttribute("role")).toBe("alert");
  });

  it("fills the coordinates from “Use my location” to six decimals", async () => {
    const geo = { request: vi.fn(async () => ({ lat: 32.88, lng: -117.2 })) };
    const view = createComposeView({ getWriter: () => null, geo });
    view.open();
    const form = view.element.querySelector("form");
    form.querySelector("[data-action=locate]").click();
    await vi.waitFor(() => expect(form.elements.lat.value).toBe("32.880000"));
    expect(form.elements.lng.value).toBe("-117.200000");
  });
});

describe("fillDeviceLocation", () => {
  /**
   * A form with latitude and longitude inputs and a status line.
   * @returns {{form: HTMLFormElement, status: HTMLParagraphElement}} - the parts
   */
  const buildLocationForm = () => {
    const form = document.createElement("form");
    for (const fieldName of ["lat", "lng"]) {
      const input = document.createElement("input");
      input.name = fieldName;
      form.append(input);
    }
    const status = document.createElement("p");
    form.append(status);
    return { form, status };
  };

  it("does nothing without a location service", async () => {
    const { form, status } = buildLocationForm();
    await fillDeviceLocation(form, status, undefined);
    await fillDeviceLocation(form, status, { request: "not a function" });
    expect(form.elements.lat.value).toBe("");
    expect(status.textContent).toBe("");
  });

  it("shows why the location could not be found and keeps the fields", async () => {
    const { form, status } = buildLocationForm();
    form.elements.lat.value = "1";
    const geo = {
      request: vi.fn(async () => {
        throw new Error("Location permission denied.");
      }),
    };
    await fillDeviceLocation(form, status, geo);
    expect(status.textContent).toBe("Location permission denied.");
    expect(form.elements.lat.value).toBe("1");
  });
});
