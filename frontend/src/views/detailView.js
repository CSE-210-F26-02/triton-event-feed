/**
 * Inline event details with the full description and event updates.
 * @module views/detailView
 */
import { h, safeHttpUrl } from "../dom.js";
import { isUpdated } from "../filters.js";
import { formatDateTime, osmUrl, statusBadges } from "../format.js";

function detailField(label, value, className) {
  if (!value) return null;
  return h(
    "div",
    { class: "detail__field" },
    h("dt", null, `${label}:`),
    h("dd", { class: className }, value),
  );
}

/**
 * Render the detail body for an event.
 * @param {object} ev EventView & {updates}
 * @param {{canEdit?: boolean, onEdit?: (ev: object) => void, onDelete?: (ev: object) => void,
 *   stale?: boolean, locale?: string, timeZone?: string}} [opts]
 * @returns {HTMLElement[]}
 */
export function renderDetail(ev, opts = {}) {
  const href = osmUrl(ev);
  const source = safeHttpUrl(ev.sourceUrl);
  const location = href
    ? h(
        "a",
        { href, target: "_blank", rel: "noopener noreferrer" },
        ev.location?.name || "View on map",
      )
    : ev.location?.name;
  const time = (iso) =>
    iso ? h("time", { datetime: iso }, formatDateTime(iso, opts)) : null;
  const badges = statusBadges(ev.status);
  const updates = [...(ev.updates || [])].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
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
      "dl",
      { class: "detail__fields" },
      detailField("Starts", time(ev.startsAt)),
      detailField("Ends", time(ev.endsAt)),
      detailField("Location", location),
      detailField("Address", ev.location?.address),
      detailField("Group", ev.group),
      detailField("Description", ev.description, "detail__desc"),
      detailField(
        "Event page",
        source &&
          h(
            "a",
            { href: source, target: "_blank", rel: "noopener noreferrer" },
            "Open event page",
          ),
      ),
      detailField("Posted by", ev.authorHandle && `@${ev.authorHandle}`),
    ),
    ev.tags?.length > 0 &&
      h(
        "ul",
        { class: "chips", "aria-label": "Tags" },
        ev.tags.map((tag) =>
          h("li", null, h("span", { class: "chip detail__tag" }, `#${tag}`)),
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
 * Create the inline detail controller.
 * @param {{root: HTMLElement, api: {getEvent(uri: string): Promise<{data: object, stale: boolean}>},
 *   canEdit?: (ev: object) => boolean, onEdit?: (ev: object) => void, onDelete?: (ev: object) => void,
 *   onOpenUri?: (uri: string) => void, onClose?: () => void,
 *   onToggleSubscribe?: (uri: string) => Promise<void>}} deps
 * @returns {{open(uri: string): Promise<void>, close(): void, element: HTMLElement,
 *   renderSubscriptions(subscribed: Set<string>): void}}
 */
export function createDetailView({
  root,
  api,
  canEdit = () => false,
  onEdit,
  onDelete,
  onOpenUri,
  onClose,
  onToggleSubscribe,
}) {
  let requestId = 0;
  let subscribed = new Set();
  let subscription = null;

  function renderSubscriptions(next) {
    subscribed = next;
    if (!subscription) return;
    const { uri, button } = subscription;
    const isSubscribed = subscribed.has(uri);
    button.setAttribute("aria-pressed", String(isSubscribed));
    button.textContent = isSubscribed ? "Subscribed" : "Subscribe";
  }

  const close = () => {
    if (root.hidden) return;
    requestId++;
    subscription = null;
    root.hidden = true;
    root.replaceChildren();
    onClose?.();
  };

  async function open(uri) {
    const currentRequest = ++requestId;
    subscription = null;
    onOpenUri?.(uri);
    root.replaceChildren(h("p", { role: "status" }, "Loading…"));
    root.hidden = false;
    root.scrollTop = 0;
    root.focus({ preventScroll: true });
    try {
      const { data, stale } = await api.getEvent(uri);
      if (currentRequest !== requestId) return;
      const fields = renderDetail(data, {
        stale,
        canEdit: canEdit(data),
        onEdit: (ev) => {
          close();
          onEdit?.(ev);
        },
        onDelete: (ev) => {
          close();
          onDelete?.(ev);
        },
      });
      if (onToggleSubscribe) {
        const button = h("button", {
          type: "button",
          class: "btn btn--gold",
          onclick: async () => {
            button.disabled = true;
            try {
              await onToggleSubscribe(uri);
            } finally {
              button.disabled = false;
            }
          },
        });
        subscription = { uri, button };
        renderSubscriptions(subscribed);
        fields.push(h("div", { class: "card__actions" }, button));
      }
      root.replaceChildren(h("div", { class: "card" }, fields));
    } catch (err) {
      if (currentRequest !== requestId) return;
      const msg =
        err?.status === 404
          ? "This event is no longer available."
          : "Could not load this event.";
      root.replaceChildren(h("p", { role: "alert" }, msg));
    }
  }

  return { open, close, element: root, renderSubscriptions };
}
