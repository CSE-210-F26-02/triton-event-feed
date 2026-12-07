/**
 * The create / edit event form's elements: one labelled field per event property (each
 * with its hint and error slot), the time zone picker, the description counter, the
 * group choice (#17), and the footer with the status lines and buttons. Building only;
 * checking the values is done by views/compose/composeValidation.js.
 * @module views/compose/composeForm
 */
import { createElementTree } from "../../dom.js";
import {
  DEFAULT_EVENT_TIME_ZONE,
  EVENT_TIME_ZONE_CHOICES,
  isoToLocalInput,
} from "../../events/eventTimeZones.js";
import { EVENT_LIMITS, countGraphemes } from "../../lexicon/eventSchema.js";
import { describeGroup } from "../../lexicon/eventView.js";
import { LISTENER_LIMITS } from "../../lexicon/listenerSchema.js";
import { buildDeleteConfirmation } from "../deleteConfirmation.js";
import {
  ADDRESS_SUGGESTIONS_LABEL,
  ADDRESS_SUGGESTIONS_LIST_ID,
} from "./addressSuggestions.js";
import {
  PLACE_SUGGESTIONS_LABEL,
  PLACE_SUGGESTIONS_LIST_ID,
} from "./placeSuggestions.js";
import { MIN_SUGGESTION_QUERY_LENGTH } from "./suggestionBox.js";
import { buildSuggestionField, comboboxAttributes } from "./suggestionList.js";

/** The form's field names, in display order (also the order errors are focused in). */
export const COMPOSE_FIELDS = Object.freeze([
  "name",
  "description",
  "timeZone",
  "startsAt",
  "endsAt",
  "locationName",
  "address",
  "lat",
  "lng",
  "group",
  "tags",
  "hashtag",
]);

/** The group choice's label for "no group" (its value is ""). */
export const NO_GROUP_LABEL = "None";

/** Help shown under the group choice. */
const GROUP_HINT = "Only groups you created are offered.";

/** Starts the id of every element of the form (fields, hints, error slots). */
const COMPOSE_ID_PREFIX = "compose-";

/**
 * The autocomplete value of every compose field. The form describes an event, not the
 * person filling it in, but Chrome's autofill guesses from field names: it would offer
 * the user's own name for "name" and their home address for "address" (and DevTools
 * logs "An element doesn't have an autocomplete attribute"). "off" says no field here
 * holds the user's personal details.
 */
export const COMPOSE_FIELD_AUTOCOMPLETE = "off";

/**
 * The hashtag box's maxlength. The lexicon limits the hashtag in UTF-8 bytes, while an
 * input's maxlength counts UTF-16 units, which are never more than the bytes, so this
 * only stops typing well past the limit; validateHashtag reports the exact byte limit.
 */
const HASHTAG_INPUT_MAX_LENGTH = LISTENER_LIMITS.hashtagMaxBytes;

/** Rows of the description box. */
const DESCRIPTION_ROWS = 4;

/** Help shown under the latitude / longitude pair, and the id linking it to both. */
const COORDINATES_HINT =
  "Needed for the map. Picking a suggested place or address, or “Use my location”, fills it in.";

/** A classroom as the campus writes it: a building code and a room (the backend's
 * campus building lists, backend/places/campus_building_lists.py). */
const CLASSROOM_EXAMPLE = "WLH 2005";

/** Help shown under the location name: it suggests places (placeSuggestions.js). */
const LOCATION_NAME_HINT = `Type ${MIN_SUGGESTION_QUERY_LENGTH} or more characters of a campus place or a classroom (like ${CLASSROOM_EXAMPLE}), then pick it from the suggestions.`;

/** Help shown under the address: it suggests addresses anywhere (addressSuggestions.js). */
const ADDRESS_HINT = `Type ${MIN_SUGGESTION_QUERY_LENGTH} or more characters of a street address, on or off campus, then pick it to fill in the map position.`;
export const COORDINATES_HINT_ID = `${COMPOSE_ID_PREFIX}coordinates-hint`;

/** Id of the delete confirmation's question (labels its alertdialog). */
const COMPOSE_DELETE_TITLE_ID = "compose-delete-title";

/** Help text under the time zone picker (also describes the Starts/Ends group). */
const TIME_ZONE_HINT =
  "Start and end use this time zone. All event times are displayed on the website in U.S. Pacific Time.";

/**
 * The id of a field's input, e.g. "compose-name".
 * @param {string} fieldName - one of COMPOSE_FIELDS
 * @returns {string} - the id
 */
export const composeFieldId = (fieldName) => `${COMPOSE_ID_PREFIX}${fieldName}`;

/**
 * The id of a field's hint, e.g. "compose-description-hint".
 * @param {string} fieldName - one of COMPOSE_FIELDS
 * @returns {string} - the id
 */
export const composeHintId = (fieldName) => `${composeFieldId(fieldName)}-hint`;

/**
 * The id of a field's error slot, e.g. "compose-name-error".
 * @param {string} fieldName - one of COMPOSE_FIELDS
 * @returns {string} - the id
 */
export const composeErrorId = (fieldName) =>
  `${composeFieldId(fieldName)}-error`;

/**
 * Read raw values from the compose form.
 * @param {HTMLFormElement} form - the compose form
 * @returns {Record<string, string>} - each field's value, by field name
 */
export function readForm(form) {
  return Object.fromEntries(
    COMPOSE_FIELDS.map((fieldName) => [
      fieldName,
      form.elements[fieldName]?.value ?? "",
    ]),
  );
}

/**
 * The description counter's text, counted the way the lexicon counts (graphemes: one
 * emoji is one character), ignoring the spaces the record will trim.
 * @param {unknown} description - the description as typed
 * @returns {string} - e.g. "42 / 3000 characters"
 */
export function describeDescriptionLength(description) {
  const characterCount = countGraphemes(String(description ?? "").trim());
  return `${characterCount} / ${EVENT_LIMITS.descriptionMaxGraphemes} characters`;
}

/**
 * Wrap one compose input with its label, optional hint and error slot. The input is
 * described by its hint and its error slot from the start, so a screen reader reads an
 * error as soon as one is shown.
 * @param {string} name - the field's name (one of COMPOSE_FIELDS); also gives its id
 * @param {string} label - the visible label text
 * @param {HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement} input - the input to
 *   wrap; its id, name, autocomplete and aria-describedby are set here
 * @param {string} [hint] - help text shown under the label, if any
 * @param {HTMLElement} [control] - what is placed in the field, when it is more than
 *   the input (the Location name box with its suggestion list); the input by default
 * @returns {HTMLDivElement} - the field's wrapper element
 */
function field(name, label, input, hint, control = input) {
  input.id = composeFieldId(name);
  input.name = name;
  input.setAttribute("autocomplete", COMPOSE_FIELD_AUTOCOMPLETE);
  input.setAttribute(
    "aria-describedby",
    hint
      ? `${composeHintId(name)} ${composeErrorId(name)}`
      : composeErrorId(name),
  );
  return createElementTree(
    "div",
    { class: "field" },
    createElementTree("label", { for: input.id }, label),
    hint &&
      createElementTree("p", { class: "hint", id: composeHintId(name) }, hint),
    control,
    createElementTree("p", { class: "field__error", id: composeErrorId(name) }),
  );
}

/**
 * The name and description fields; the description shows a live character counter.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the two fields
 */
function buildTextFields(event) {
  const description = event?.description ?? "";
  return [
    field(
      "name",
      "Event name",
      createElementTree("input", {
        required: true,
        maxlength: EVENT_LIMITS.nameMaxGraphemes,
        value: event?.name ?? "",
      }),
    ),
    field(
      "description",
      "Description",
      createElementTree("textarea", {
        rows: DESCRIPTION_ROWS,
        maxlength: EVENT_LIMITS.descriptionMaxGraphemes,
        value: description,
      }),
      describeDescriptionLength(description),
    ),
  ];
}

/**
 * The time zone picker, on Pacific Time unless the host picks another zone.
 * @returns {HTMLElement} - the field
 */
function buildTimeZoneField() {
  const options = EVENT_TIME_ZONE_CHOICES.map(({ timeZone, label }) =>
    createElementTree(
      "option",
      { value: timeZone, selected: timeZone === DEFAULT_EVENT_TIME_ZONE },
      label,
    ),
  );
  return field(
    "timeZone",
    "Event time zone",
    createElementTree("select", { required: true }, options),
    TIME_ZONE_HINT,
  );
}

/**
 * One date-and-time input, showing a saved time in the default zone.
 * @param {string|undefined} isoDateTime - the saved timestamp, if any
 * @returns {HTMLInputElement} - the input
 */
const buildTimeInput = (isoDateTime) =>
  createElementTree("input", {
    type: "datetime-local",
    required: true,
    value: isoToLocalInput(isoDateTime),
  });

/**
 * The Starts / Ends pair, shown in the default zone and described by the zone's hint.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement} - the row holding both fields
 */
const buildTimeFieldsRow = (event) =>
  createElementTree(
    "div",
    {
      class: "field-row",
      role: "group",
      "aria-describedby": composeHintId("timeZone"),
    },
    field("startsAt", "Starts", buildTimeInput(event?.startsAt)),
    field("endsAt", "Ends", buildTimeInput(event?.endsAt)),
  );

/**
 * The place name and address (each with its suggestions), the map position fields,
 * and "Use my location".
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the fields, in order
 */
function buildLocationFields(event) {
  const eventLocation = event?.location || {};
  return [
    buildLocationNameField(eventLocation),
    buildAddressField(eventLocation),
    ...buildCoordinateFields(eventLocation),
    createElementTree(
      "button",
      { type: "button", class: "button", dataset: { action: "locate" } },
      "Use my location",
    ),
  ];
}

/**
 * The place name field, with its place suggestions under the box
 * (placeSuggestions.js).
 * @param {{name?: string}} eventLocation - the edited event's location, or {}
 * @returns {HTMLDivElement} - the field
 */
function buildLocationNameField(eventLocation) {
  const locationNameInput = createElementTree("input", {
    required: true,
    maxlength: EVENT_LIMITS.locationNameMaxGraphemes,
    value: eventLocation.name ?? "",
    placeholder: "Price Center East",
    ...comboboxAttributes(PLACE_SUGGESTIONS_LIST_ID),
  });
  return field(
    "locationName",
    "Location name",
    locationNameInput,
    LOCATION_NAME_HINT,
    buildSuggestionField(locationNameInput, {
      listId: PLACE_SUGGESTIONS_LIST_ID,
      label: PLACE_SUGGESTIONS_LABEL,
    }),
  );
}

/**
 * The address field, with its address suggestions under the box
 * (addressSuggestions.js).
 * @param {{address?: string}} eventLocation - the edited event's location, or {}
 * @returns {HTMLDivElement} - the field
 */
function buildAddressField(eventLocation) {
  const addressInput = createElementTree("input", {
    maxlength: EVENT_LIMITS.addressMaxGraphemes,
    value: eventLocation.address ?? "",
    ...comboboxAttributes(ADDRESS_SUGGESTIONS_LIST_ID),
  });
  return field(
    "address",
    "Address (optional)",
    addressInput,
    ADDRESS_HINT,
    buildSuggestionField(addressInput, {
      listId: ADDRESS_SUGGESTIONS_LIST_ID,
      label: ADDRESS_SUGGESTIONS_LABEL,
    }),
  );
}

/**
 * One latitude or longitude input.
 * @param {unknown} value - the saved coordinate, if any
 * @returns {HTMLInputElement} - the input
 */
const buildCoordinateInput = (value) =>
  createElementTree("input", {
    inputmode: "decimal",
    "aria-required": "true",
    value: value ?? "",
  });

/**
 * The latitude / longitude pair, and one hint below the pair for both. Every event
 * needs a map position (lexicons/app/communitymap/event.json). The hint is shared, not
 * inside the Latitude field, so it does not push that input below the Longitude one.
 * @param {{lat?: string, lng?: string}} eventLocation - the edited event's location
 * @returns {HTMLElement[]} - the row holding both fields, then the shared hint
 */
function buildCoordinateFields(eventLocation) {
  const latitudeInput = buildCoordinateInput(eventLocation.lat);
  const longitudeInput = buildCoordinateInput(eventLocation.lng);
  const row = createElementTree(
    "div",
    { class: "field-row" },
    field("lat", "Latitude", latitudeInput),
    field("lng", "Longitude", longitudeInput),
  );
  for (const coordinateInput of [latitudeInput, longitudeInput])
    coordinateInput.setAttribute(
      "aria-describedby",
      `${COORDINATES_HINT_ID} ${coordinateInput.getAttribute("aria-describedby")}`,
    );
  const hint = createElementTree(
    "p",
    { class: "hint", id: COORDINATES_HINT_ID },
    COORDINATES_HINT,
  );
  return [row, hint];
}

/**
 * One option of the group choice. Its value is the group record's AT URI, and its
 * data-cid the record version's fingerprint, together the event's `group` strongRef.
 * @param {{uri: string, cid: string, label: string}} groupChoice - the group
 * @param {boolean} selected - whether it is the chosen group
 * @returns {HTMLOptionElement} - the option
 */
const buildGroupOption = ({ uri, cid, label }, selected) =>
  createElementTree(
    "option",
    { value: uri, selected, dataset: { cid } },
    label,
  );

/**
 * The event's current group as a choice, or null when it has none.
 * @param {object|null} event - the event being edited, or null
 * @returns {{uri: string, cid: string, label: string}|null} - the current group
 */
function currentGroupChoice(event) {
  const group = describeGroup(event?.group, event?.groupName);
  if (!group || typeof event.group.cid !== "string") return null;
  return { uri: group.uri, cid: event.group.cid, label: group.label };
}

/**
 * The group choice: "None" and the event's current group, until fillGroupChoices adds
 * the user's own groups once they have loaded.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement} - the field
 */
function buildGroupField(event) {
  const currentGroup = currentGroupChoice(event);
  return field(
    "group",
    "Group (optional)",
    createElementTree(
      "select",
      null,
      createElementTree("option", { value: "" }, NO_GROUP_LABEL),
      currentGroup && buildGroupOption(currentGroup, true),
    ),
    GROUP_HINT,
  );
}

/**
 * Offer the user's own groups in the group choice, keeping the chosen group (even when
 * it is not one of theirs, so editing never changes it silently).
 * @param {HTMLFormElement} form - the compose form
 * @param {{uri: string, cid: string, name: string}[]} ownGroups - the user's groups
 *   (GroupViews from GET /api/groups/records?author=)
 * @returns {void}
 */
export function fillGroupChoices(form, ownGroups) {
  const select = form.elements.group;
  if (!select) return;
  const chosenOption = select.selectedOptions[0];
  const choices = ownGroups
    .filter((group) => typeof group?.uri === "string")
    .map((group) => ({ uri: group.uri, cid: group.cid, label: group.name }));
  if (
    chosenOption?.value &&
    !choices.some((choice) => choice.uri === chosenOption.value)
  )
    choices.push({
      uri: chosenOption.value,
      cid: chosenOption.dataset.cid,
      label: chosenOption.textContent,
    });
  select.replaceChildren(
    createElementTree("option", { value: "" }, NO_GROUP_LABEL),
    ...choices.map((choice) =>
      buildGroupOption(choice, choice.uri === chosenOption?.value),
    ),
  );
}

/**
 * The chosen group as the event record's `group` strongRef.
 * @param {HTMLFormElement} form - the compose form
 * @returns {{uri: string, cid: string}|null} - the link, or null for "None"
 */
export function readGroupReference(form) {
  const chosenOption = form.elements.group?.selectedOptions?.[0];
  if (!chosenOption?.value || !chosenOption.dataset.cid) return null;
  return { uri: chosenOption.value, cid: chosenOption.dataset.cid };
}

/**
 * The tags and Bluesky hashtag fields.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the two fields
 */
const buildTagFields = (event) => [
  field(
    "tags",
    "Tags",
    createElementTree("input", {
      value: (event?.tags || []).join(", "),
      placeholder: "free food, music",
    }),
    `Comma-separated, up to ${EVENT_LIMITS.tagsMaxCount}.`,
  ),
  field(
    "hashtag",
    "Sync from Bluesky hashtag (optional)",
    createElementTree("input", {
      maxlength: HASHTAG_INPUT_MAX_LENGTH,
      placeholder: "ucsdhackathon",
    }),
    "Your Bluesky posts with this hashtag appear as updates on the event.",
  ),
];

/**
 * A footer button.
 * @param {object} attributes - its attributes (type defaults to "button")
 * @param {string} label - its text
 * @returns {HTMLButtonElement} - the button
 */
const buildFooterButton = (attributes, label) =>
  createElementTree("button", { type: "button", ...attributes }, label);

/**
 * The Create / Save, Delete (when editing) and Cancel buttons.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement} - the button row
 */
const buildFormButtons = (event) =>
  createElementTree(
    "div",
    { class: "card__actions" },
    buildFooterButton(
      { type: "submit", class: "button button--primary" },
      event ? "Save changes" : "Create event",
    ),
    event &&
      buildFooterButton(
        { class: "button button--danger", dataset: { action: "delete" } },
        "Delete",
      ),
    buildFooterButton(
      { class: "button", dataset: { action: "cancel" } },
      "Cancel",
    ),
  );

/**
 * The status lines (a hidden one that announces validation errors, and the visible
 * save status), the buttons, and the delete confirmation when editing.
 * @param {object|null} event - the event being edited, or null
 * @returns {(HTMLElement|null)[]} - the elements, in order
 */
const buildFormFooter = (event) => [
  createElementTree("p", {
    class: "visually-hidden",
    role: "status",
    dataset: { validationStatus: "" },
  }),
  createElementTree("p", { class: "form-status", role: "status" }),
  buildFormButtons(event),
  event &&
    buildDeleteConfirmation({
      eventName: event.name,
      titleId: COMPOSE_DELETE_TITLE_ID,
    }),
];

/**
 * Build the compose form element (pre-filled when editing).
 * @param {object|null} event - the EventView being edited, or null for a new event
 * @returns {HTMLFormElement} - the form
 */
export function buildForm(event) {
  return createElementTree(
    "form",
    { class: "compose", novalidate: true },
    ...buildTextFields(event),
    buildTimeZoneField(),
    buildTimeFieldsRow(event),
    ...buildLocationFields(event),
    buildGroupField(event),
    ...buildTagFields(event),
    ...buildFormFooter(event),
  );
}
