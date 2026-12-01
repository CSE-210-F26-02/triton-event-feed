/**
 * Event detail <dialog>: full description, calendar/map actions, and updates from GET /api/event.
 * @module views/detailView
 */
import { closeDialog, h, openDialog, safeHttpUrl } from "../dom.js";
import { isUpdated } from "../filters.js";
import {
  buildIcs,
  directionLinks,
  formatDateTime,
  formatTimeWindow,
  googleCalendarUrl,
  icsFilename,
  osmUrl,
  statusBadges,
} from "../format.js";
import { runInBackground } from "../util.js";

function downloadIcs(ev) {
  const blob = new Blob([buildIcs(ev)], {
    type: "text/calendar;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: icsFilename(ev), hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Accessible dropdown menu triggered by a button.
 * @param {string} label
 * @param {HTMLElement[]} items
 * @returns {HTMLElement}
 */
function actionMenu(label, items) {
  const panel = h("div", { class: "menu__panel", role: "menu", hidden: true });
  const trigger = h(
    "button",
    {
      type: "button",
      class: "btn",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      onclick: () => {
        const open = panel.hidden;
        panel.hidden = !open;
        trigger.setAttribute("aria-expanded", String(open));
      },
    },
    label,
  );
  const close = () => {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  };
  for (const item of items) {
    item.setAttribute("role", "menuitem");
    item.addEventListener("click", close);
    panel.append(item);
  }
  return h("div", { class: "menu" }, trigger, panel);
}

function buildDirectionsMenu(ev, { toast = () => {}, clipboard } = {}) {
  const links = directionLinks(ev);
  const items = [];
  if (links.googleMaps) {
    items.push(
      h(
        "a",
        {
          class: "menu__item",
          href: links.googleMaps,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        "Google Maps",
      ),
    );
  }
  if (links.appleMaps) {
    items.push(
      h(
        "a",
        {
          class: "menu__item",
          href: links.appleMaps,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        "Apple Maps",
      ),
    );
  }
  if (links.osm) {
    items.push(
      h(
        "a",
        {
          class: "menu__item",
          href: links.osm,
          target: "_blank",
          rel: "noopener noreferrer",
        },
        "OpenStreetMap",
      ),
    );
  }
  if (links.coordsText) {
    items.push(
      h(
        "button",
        {
          type: "button",
          class: "menu__item",
          onclick: () => {
            const clip = clipboard ?? globalThis.navigator?.clipboard;
            if (!clip?.writeText) {
              toast("Could not copy coordinates.", { kind: "error" });
              return;
            }
            runInBackground(
              clip
                .writeText(links.coordsText)
                .then(() => toast("Copied coordinates"))
                .catch(() =>
                  toast("Could not copy coordinates.", { kind: "error" }),
                ),
              "Copying coordinates",
            );
          },
        },
        "Copy coordinates",
      ),
    );
  }
  return items.length ? actionMenu("Get directions", items) : null;
}

function buildCalendarMenu(ev, { onDownloadIcs = downloadIcs } = {}) {
  if (ev.status === "ended") return null;
  return actionMenu("Add to calendar", [
    h(
      "button",
      {
        type: "button",
        class: "menu__item",
        onclick: () => onDownloadIcs(ev),
      },
      "Download .ics",
    ),
    h(
      "a",
      {
        class: "menu__item",
        href: googleCalendarUrl(ev),
        target: "_blank",
        rel: "noopener noreferrer",
      },
      "Google Calendar",
    ),
  ]);
}

/**
 * Render the dialog body for an event.
 * @param {object} ev EventView & {updates}
 * @param {{canEdit?: boolean, onEdit?: (ev: object) => void, onDelete?: (ev: object) => void,
 *   onDownloadIcs?: (ev: object) => void, toast?: (msg: string, o?: object) => void,
 *   clipboard?: {writeText(s: string): Promise<void>},
 *   stale?: boolean, locale?: string, timeZone?: string}} [opts]
 * @returns {HTMLElement[]}
 */
export function renderDetail(ev, opts = {}) {
  const href = osmUrl(ev);
  const source = safeHttpUrl(ev.sourceUrl);
  const badges = statusBadges(ev.status);
  const updates = [...(ev.updates || [])].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  const detailActions = [
    buildDirectionsMenu(ev, opts),
    buildCalendarMenu(ev, opts),
  ].filter(Boolean);

  return [
    h("h2", { id: "detail-title" }, ev.name),
    h(
      "div",
      { class: "card__badges" },
      ...badges.map((b) =>
        h("span", { class: `badge badge--${b.mod}` }, b.label),
      ),
      isUpdated(ev) && h("span", { class: "badge badge--updated" }, "Updated"),
      opts.stale && h("span", { class: "badge" }, "Saved copy"),
    ),
    ev.status === "ended" &&
      h(
        "p",
        { class: "notice notice--ended", role: "status" },
        "This event has ended.",
      ),
    h(
      "p",
      null,
      h(
        "time",
        { datetime: ev.startsAt },
        formatTimeWindow(ev.startsAt, ev.endsAt, opts),
      ),
    ),
    h(
      "p",
      null,
      href
        ? h(
            "a",
            { href, target: "_blank", rel: "noopener noreferrer" },
            ev.location?.name,
          )
        : ev.location?.name,
      ev.location?.address &&
        h("span", { class: "muted" }, ` — ${ev.location.address}`),
    ),
    detailActions.length > 0 &&
      h("div", { class: "card__actions" }, ...detailActions),
    ev.group &&
      h(
        "p",
        { class: "card__group" },
        ev.groupUri
          ? h(
              "button",
              {
                type: "button",
                class: "linklike card__group-link",
                onclick: () => opts.onGroupClick?.(ev.groupUri),
              },
              ev.group,
            )
          : ev.group,
      ),
    ev.authorHandle &&
      h("p", { class: "muted" }, `Posted by @${ev.authorHandle}`),
    ev.description && h("p", { class: "detail__desc" }, ev.description),
    source &&
      h(
        "p",
        null,
        h(
          "a",
          { href: source, target: "_blank", rel: "noopener noreferrer" },
          "Event page",
        ),
      ),
    h(
      "section",
      { "aria-labelledby": "detail-updates" },
      h("h3", { id: "detail-updates" }, "Updates"),
      updates.length
        ? h(
            "ol",
            { class: "updates" },
            updates.map((u) =>
              h(
                "li",
                null,
                h(
                  "time",
                  { datetime: u.createdAt, class: "muted" },
                  formatDateTime(u.createdAt, opts),
                ),
                h("p", null, u.text),
              ),
            ),
          )
        : h("p", { class: "muted" }, "No announcements yet."),
    ),
    opts.canEdit &&
      h(
        "div",
        { class: "card__actions" },
        h(
          "button",
          { type: "button", class: "btn", onclick: () => opts.onEdit?.(ev) },
          "Edit",
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn btn--danger",
            onclick: () => opts.onDelete?.(ev),
          },
          "Delete",
        ),
      ),
  ];
}

/**
 * Create the detail dialog controller.
 * @param {{api: {getEvent(uri: string): Promise<{data: object, stale: boolean}>},
 *   canEdit?: (ev: object) => boolean, toast?: (msg: string, o?: object) => void,
 *   onEdit?: (ev: object) => void, onDelete?: (ev: object) => void,
 *   onOpenUri?: (uri: string) => void, onClose?: () => void}} deps
 * @returns {{open(uri: string): Promise<void>, close(): void, element: HTMLDialogElement}}
 */
export function createDetailView({
  api,
  canEdit = () => false,
  toast = () => {},
  onEdit,
  onDelete,
  onOpenUri,
  onClose,
  onGroupClick,
}) {
  const body = h("div", { class: "dialog__body" });
  const close = () => {
    closeDialog(dialog);
    onClose?.();
  };
  const dialog = h(
    "dialog",
    { class: "dialog", "aria-labelledby": "detail-title" },
    h(
      "button",
      {
        type: "button",
        class: "btn dialog__close",
        "aria-label": "Close",
        onclick: close,
      },
      "×",
    ),
    body,
  );
  dialog.addEventListener("close", () => onClose?.());

  async function open(uri) {
    onOpenUri?.(uri);
    body.replaceChildren(
      h("p", { id: "detail-title", role: "status" }, "Loading…"),
    );
    openDialog(dialog);
    try {
      const { data, stale } = await api.getEvent(uri);
      body.replaceChildren(
        ...renderDetail(data, {
          stale,
          toast,
          canEdit: canEdit(data),
          onEdit: (ev) => {
            close();
            onEdit?.(ev);
          },
          onDelete: (ev) => {
            close();
            onDelete?.(ev);
          },
          onGroupClick: (groupUri) => {
            close();
            onGroupClick?.(groupUri);
          },
        }).filter(Boolean),
      );
    } catch (err) {
      const msg =
        err?.status === 404
          ? "This event is no longer available."
          : "Could not load this event.";
      body.replaceChildren(h("p", { id: "detail-title", role: "alert" }, msg));
    }
  }

  return { open, close, element: dialog };
}
