import eventLexicon from "../../lexicons/app/communitymap/event.json";
import { describe, expect, it, vi } from "vitest";
import {
  buildEventRecord,
  EVENT_TEXT_LIMITS,
  parseTags,
  validateEventRecord,
} from "../src/records.js";
import {
  buildForm,
  createComposeView,
  isoToLocalInput,
  localInputToIso,
  readForm,
  showErrors,
  validateForm,
} from "../src/views/composeView.js";
import { sampleEvent } from "./helpers.js";

const futureStart = Date.now() + 86_400_000;
const valid = {
  name: "Study jam",
  description: "",
  startsAt: isoToLocalInput(new Date(futureStart)),
  endsAt: isoToLocalInput(new Date(futureStart + 7_200_000)),
  locationName: "Geisel",
  address: "",
  lat: "",
  lng: "",
  tags: "#Study, quiet, study",
  group: "",
  hashtag: "",
};

describe("records", () => {
  it("keeps the form limits aligned with the lexicon", () => {
    const { name, description } = eventLexicon.defs.main.record.properties;
    expect(name).toMatchObject(EVENT_TEXT_LIMITS.name);
    expect(description).toMatchObject(EVENT_TEXT_LIMITS.description);
  });
  it("normalizes tags like the backend", () => {
    expect(parseTags(" #Food, music ,food,, ")).toEqual(["food", "music"]);
  });

  it("builds a lexicon-shaped record: strings for lat/lng, omits empties, ISO createdAt", () => {
    const record = buildEventRecord({
      name: " X ",
      startsAt: "s",
      endsAt: "e",
      locationName: "L",
      lat: 32.5,
      lng: "-117",
      tags: "",
      group: "",
    });
    expect(record).toEqual({
      $type: "app.communitymap.event",
      name: "X",
      startsAt: "s",
      endsAt: "e",
      location: { name: "L", lat: "32.5", lng: "-117" },
      createdAt: record.createdAt,
    });
    expect(new Date(record.createdAt).toISOString()).toBe(record.createdAt);
  });
});

describe("compose validation", () => {
  it("accepts a valid form and converts datetime-local to ISO", () => {
    const { record, errors } = validateForm(valid);
    expect(errors).toEqual({});
    expect(record.startsAt).toBe(
      new Date(Math.floor(futureStart / 60_000) * 60_000).toISOString(),
    );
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

  it("requires the end to be strictly after the start", () => {
    expect(
      validateForm({
        ...valid,
        endsAt: isoToLocalInput(new Date(futureStart - 3_600_000)),
      }).errors.endsAt,
    ).toMatch(/after start/);
    expect(
      validateForm({ ...valid, endsAt: valid.startsAt }).errors.endsAt,
    ).toBe("End must be after start.");
  });

  it("rejects a past start for new events and allows editing an existing start", () => {
    const startsAt = new Date(Date.now() - 3_600_000).toISOString();
    const values = { ...valid, startsAt: isoToLocalInput(startsAt) };
    expect(validateForm(values).errors.startsAt).toMatch(/past/);
    expect(validateForm(values, { startsAt }).errors.startsAt).toBeUndefined();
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
      group: "g".repeat(101),
      address: "a".repeat(301),
    });
    expect(Object.keys(errors).sort()).toEqual([
      "address",
      "description",
      "group",
      "name",
      "tags",
    ]);
    expect(
      validateForm({ ...valid, tags: "x".repeat(33) }).errors.tags,
    ).toMatch(/32/);
    // 100 three-byte characters fit the current lexicon.
    expect(
      validateEventRecord(
        buildEventRecord({
          ...valid,
          name: "€".repeat(100),
          startsAt: "x",
          endsAt: "x",
        }),
      ).name,
    ).toBeUndefined();
  });

  it("validates coordinates (both or neither, in range)", () => {
    expect(validateForm({ ...valid, lat: "32.88" }).errors.lat).toMatch(/both/);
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
  });

  it("interprets the same clock time differently by zone and season", () => {
    expect(localInputToIso("2027-01-15T18:00", "America/New_York")).toBe(
      "2027-01-15T23:00:00.000Z",
    );
    expect(localInputToIso("2027-07-15T18:00", "America/New_York")).toBe(
      "2027-07-15T22:00:00.000Z",
    );
    expect(localInputToIso("2027-07-15T18:00", "America/Los_Angeles")).toBe(
      "2027-07-16T01:00:00.000Z",
    );
  });

  it("validates skipped times and preserves an existing event's repeated hour", () => {
    const timeZone = "America/New_York";
    expect(
      validateForm({ ...valid, timeZone, startsAt: "2027-03-14T02:30" }).errors
        .startsAt,
    ).toMatch(/does not exist/);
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

  it("marks invalid fields accessibly and focuses the first", () => {
    const form = buildForm(null);
    document.body.replaceChildren(form);
    const { errors } = validateForm(readForm(form));
    showErrors(form, errors);
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("true");
    expect(form.elements.name.getAttribute("aria-describedby")).toBe(
      "c-name-err",
    );
    expect(form.querySelector("#c-name-err").textContent).toMatch(/required/);
    expect(document.activeElement).toBe(form.elements.name);
  });

  it("prefills when editing", () => {
    const form = buildForm(sampleEvent());
    expect(readForm(form)).toMatchObject({
      name: "Taco Tuesday",
      locationName: "Price Center",
      lat: "32.8797",
      tags: "food, free",
      group: "Triton Eats",
    });
  });
});

describe("compose submit", () => {
  const fill = (form, values) =>
    Object.entries(values).forEach(([k, v]) => {
      form.elements[k].value = v;
    });
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("updates the counter, announces the time error and blocks invalid times", () => {
    const view = createComposeView({ getWriter: () => null });
    view.open();
    const form = view.element.querySelector("form");
    fill(form, { ...valid, description: "🎉", endsAt: valid.startsAt });
    form.elements.description.dispatchEvent(
      new Event("input", { bubbles: true }),
    );
    form.elements.endsAt.dispatchEvent(new Event("input", { bubbles: true }));
    const button = form.querySelector("[type=submit]");
    expect(button.disabled).toBe(true);
    expect(
      form.elements.description.parentElement.querySelector(".hint")
        .textContent,
    ).toBe("1 / 3000 characters");
    expect(form.querySelector("[data-validation-status]").textContent).toBe(
      "End must be after start.",
    );
    form.elements.endsAt.value = valid.endsAt;
    form.elements.endsAt.dispatchEvent(new Event("input", { bubbles: true }));
    expect(button.disabled).toBe(false);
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
    fill(form, { ...valid, hashtag: "#StudyJam" });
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
      updateEvent: vi.fn(async () => ({ uri: "u" })),
      createListener: vi.fn(),
    };
    const view = createComposeView({ getWriter: () => writer });
    const ev = sampleEvent({ createdAt: "2026-11-01T00:00:00.000Z" });
    view.open(ev);
    view.element
      .querySelector("form")
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    const [rkey, record] = writer.updateEvent.mock.calls[0];
    expect(rkey).toBe("3kabc");
    expect(record.createdAt).toBe("2026-11-01T00:00:00.000Z");
    expect(writer.createListener).not.toHaveBeenCalled();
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

  it("deletes after confirmation", async () => {
    const writer = { deleteEvent: vi.fn(async () => ({})) };
    const onDeleted = vi.fn();
    const view = createComposeView({
      getWriter: () => writer,
      onDeleted,
      confirmImpl: () => true,
    });
    await view.remove(sampleEvent());
    expect(writer.deleteEvent).toHaveBeenCalledWith("3kabc");
    expect(onDeleted).toHaveBeenCalledWith(sampleEvent().uri);
  });
});
