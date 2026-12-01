/**
 * Create group form in a <dialog>, validated client-side against app.communitymap.group.
 * @module views/groupFormView
 */
import { closeDialog, h, openDialog } from "../dom.js";
import { buildGroupRecord, validateGroupRecord } from "../records.js";
import { runInBackground } from "../util.js";

/**
 * Create the "New group" dialog controller.
 * @param {{getWriter: () => object|null,
 *   onCreated?: (group: {uri: string, cid: string, name: string, description: string, authorDid: string}) => void}} deps
 * @returns {{open(): void, element: HTMLDialogElement}}
 */
export function createGroupFormView({ getWriter, onCreated }) {
  const dialog = h("dialog", {
    class: "dialog",
    "aria-labelledby": "group-form-title",
  });

  function open() {
    const nameInput = h("input", {
      id: "g-name",
      name: "name",
      required: true,
      maxlength: 100,
      placeholder: "UCSD Hiking Club",
    });
    const nameErr = h("p", { class: "field__error", id: "g-name-err" });
    const descInput = h("textarea", {
      id: "g-description",
      name: "description",
      rows: 4,
      maxlength: 3000,
      placeholder: "Weekly hikes and outdoor trips around San Diego.",
    });
    const descErr = h("p", { class: "field__error", id: "g-description-err" });
    const status = h("p", { class: "form-status", role: "status" });
    const submitBtn = h(
      "button",
      { type: "submit", class: "btn btn--primary" },
      "Create group",
    );

    const form = h(
      "form",
      { class: "compose", novalidate: true },
      h(
        "div",
        { class: "field" },
        h("label", { for: "g-name" }, "Group name"),
        nameInput,
        nameErr,
      ),
      h(
        "div",
        { class: "field" },
        h("label", { for: "g-description" }, "Description (optional)"),
        descInput,
        descErr,
      ),
      status,
      h(
        "div",
        { class: "card__actions" },
        submitBtn,
        h(
          "button",
          {
            type: "button",
            class: "btn",
            onclick: () => closeDialog(dialog),
          },
          "Cancel",
        ),
      ),
    );

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      runInBackground(save(), "Creating group");
    });

    async function save() {
      const record = buildGroupRecord({
        name: nameInput.value,
        description: descInput.value,
      });
      const errors = validateGroupRecord(record);
      nameErr.textContent = errors.name || "";
      nameInput.setAttribute("aria-invalid", String(Boolean(errors.name)));
      descErr.textContent = errors.description || "";
      descInput.setAttribute(
        "aria-invalid",
        String(Boolean(errors.description)),
      );
      if (errors.name) {
        nameInput.focus();
        return;
      }
      if (errors.description) {
        descInput.focus();
        return;
      }
      const writer = getWriter();
      if (!writer) {
        status.textContent = "Log in to create groups.";
        return;
      }
      submitBtn.disabled = true;
      status.textContent = "Creating…";
      try {
        const res = await writer.createGroup(record);
        closeDialog(dialog);
        onCreated?.({
          uri: res.uri,
          cid: res.cid,
          authorDid: writer.did,
          authorHandle: writer.handle,
          name: record.name,
          description: record.description || "",
          createdAt: record.createdAt,
          eventCount: 0,
        });
      } catch (err) {
        status.textContent = `Could not create group: ${err.message}`;
      } finally {
        submitBtn.disabled = false;
      }
    }

    dialog.replaceChildren(
      h("h2", { id: "group-form-title" }, "New group"),
      form,
    );
    openDialog(dialog);
  }

  return { open, element: dialog };
}
