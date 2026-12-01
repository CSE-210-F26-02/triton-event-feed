/**
 * Primary (accessible) list view: event cards grouped by day, with "Load more"
 * + IntersectionObserver infinite scroll, and empty / loading / offline states.
 * @module views/listView
 */
import { h } from "../dom.js";
import { groupByDay, isUpdated } from "../filters.js";
import {
  formatDistance,
  formatTimeWindow,
  osmUrl,
  statusBadges,
} from "../format.js";

/**
 * @typedef {{onOpen?: (uri: string) => void, onTagClick?: (tag: string) => void,
 *   onToggleSubscribe?: (uri: string) => void, activeTags?: string[],
 *   subscribed?: Set<string>, locale?: string, timeZone?: string}} CardOpts
 */

/**
 * Render one event card.
 * @param {object} ev EventView
 * @param {CardOpts} [opts]
 * @returns {HTMLElement}
 */
export function renderCard(ev, opts = {}) {
  const {
    onOpen,
    onTagClick,
    onToggleSubscribe,
    onGroupClick,
    activeTags = [],
    subscribed = new Set(),
  } = opts;
  const titleId = `ev-${hashId(ev.uri)}`;
  const badges = statusBadges(ev.status);
  const href = osmUrl(ev);
  const isSub = subscribed.has(ev.uri);
  const distance = formatDistance(ev.distanceKm);

  return h(
    "article",
    { class: "card", "aria-labelledby": titleId, dataset: { uri: ev.uri } },
    h(
      "div",
      { class: "card__badges" },
      ...badges.map((b) =>
        h("span", { class: `badge badge--${b.mod}` }, b.label),
      ),
      isUpdated(ev) && h("span", { class: "badge badge--updated" }, "Updated"),
    ),
    h(
      "h3",
      { class: "card__title", id: titleId },
      h(
        "button",
        {
          type: "button",
          class: "linklike",
          dataset: { focusKey: `open:${ev.uri}` },
          onclick: () => onOpen?.(ev.uri),
        },
        ev.name,
      ),
    ),
    h(
      "p",
      { class: "card__time" },
      h(
        "time",
        { datetime: ev.startsAt },
        formatTimeWindow(ev.startsAt, ev.endsAt, opts),
      ),
    ),
    h(
      "p",
      { class: "card__loc" },
      href
        ? h(
            "a",
            { href, target: "_blank", rel: "noopener noreferrer" },
            ev.location?.name || "Map",
          )
        : ev.location?.name,
      distance && h("span", { class: "card__dist" }, ` · ${distance}`),
    ),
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
                dataset: { focusKey: `group:${ev.uri}` },
                onclick: () => onGroupClick?.(ev.groupUri),
              },
              ev.group,
            )
          : ev.group,
      ),
    ev.tags?.length &&
      h(
        "ul",
        { class: "chips", "aria-label": "Tags" },
        ev.tags.map((t) =>
          h(
            "li",
            null,
            h(
              "button",
              {
                type: "button",
                class: "chip",
                "aria-pressed": String(activeTags.includes(t)),
                "aria-label": `Filter by tag ${t}`,
                dataset: { focusKey: `tag:${ev.uri}:${t}` },
                onclick: () => onTagClick?.(t),
              },
              `#${t}`,
            ),
          ),
        ),
      ),
    h(
      "div",
      { class: "card__actions" },
      h(
        "button",
        {
          type: "button",
          class: `btn ${isSub ? "btn--on" : ""}`,
          "aria-pressed": String(isSub),
          dataset: { focusKey: `sub:${ev.uri}` },
          onclick: () => onToggleSubscribe?.(ev.uri),
        },
        isSub ? "Subscribed" : "Subscribe",
      ),
    ),
  );
}

/** Multiplier of the 31-based string hash (as in Java's String.hashCode). */
const HASH_MULTIPLIER = 31;
/** Radix of the id text: digits plus lowercase letters. */
const HASH_ID_RADIX = 36;

/**
 * Short, stable id for a string (used to build unique element ids from event URIs).
 * Math.imul keeps the running hash a 32-bit integer, so it never loses precision.
 * @param {string} text
 * @returns {string} unsigned base-36 hash of `text`
 */
function hashId(text) {
  let hash = 0;
  for (let index = 0; index < text.length; index++)
    hash = Math.imul(hash, HASH_MULTIPLIER) + text.charCodeAt(index);
  return (hash >>> 0).toString(HASH_ID_RADIX);
}

/**
 * @typedef {{events: object[], hasMore?: boolean, loading?: boolean, stale?: boolean,
 *   savedAt?: number, error?: string|null, now?: Date} & CardOpts} ListState
 */

/**
 * Create the list view.
 * @param {HTMLElement} root
 * @param {{onLoadMore?: () => void, IntersectionObserverImpl?: typeof IntersectionObserver|null}} [opts]
 * @returns {{render(state: ListState): void, destroy(): void}}
 */
export function createListView(
  root,
  {
    onLoadMore,
    IntersectionObserverImpl = globalThis.IntersectionObserver ?? null,
  } = {},
) {
  let loading = false;
  let hasMore = false;
  const more = () => {
    if (!loading && hasMore) onLoadMore?.();
  };
  const observer = IntersectionObserverImpl
    ? new IntersectionObserverImpl(
        (entries) => entries.some((e) => e.isIntersecting) && more(),
        { rootMargin: "400px" },
      )
    : null;

  function render(state) {
    loading = Boolean(state.loading);
    hasMore = Boolean(state.hasMore);
    const focusKey = document.activeElement?.dataset?.focusKey;
    observer?.disconnect();
    root.setAttribute("aria-busy", String(loading));
    root.replaceChildren(...content(state));
    if (focusKey)
      [...root.querySelectorAll("[data-focus-key]")]
        .find((el) => el.dataset.focusKey === focusKey)
        ?.focus();
    const sentinel = root.querySelector(".load-more");
    if (sentinel && observer) observer.observe(sentinel);
  }

  function content(state) {
    const nodes = [];
    if (state.stale) nodes.push(staleBanner(state.savedAt));
    if (state.error)
      nodes.push(
        h("p", { class: "notice notice--error", role: "alert" }, state.error),
      );

    const events = state.events || [];

    if (!events.length) {
      if (!state.loading && !state.error) {
        nodes.push(
          h(
            "p",
            { class: "empty" },
            state.emptyText ||
              "No events match your filters. Try clearing a tag or search.",
          ),
        );
      }
    } else if (state.sort === "newest") {
      nodes.push(
        h(
          "section",
          { class: "day", "aria-labelledby": "sort-newest" },
          h("h2", { class: "day__title", id: "sort-newest" }, "Newest"),
          h(
            "div",
            { class: "grid" },
            events.map((ev) => renderCard(ev, state)),
          ),
        ),
      );
    } else {
      for (const g of groupByDay(events, {
        now: state.now,
        locale: state.locale,
      })) {
        const id = `day-${g.key}`;
        nodes.push(
          h(
            "section",
            { class: "day", "aria-labelledby": id },
            h("h2", { class: "day__title", id }, g.label),
            h(
              "div",
              { class: "grid" },
              g.events.map((ev) => renderCard(ev, state)),
            ),
          ),
        );
      }
    }

    if (state.loading)
      nodes.push(
        h("p", { class: "loading", role: "status" }, "Loading events…"),
      );
    if (state.hasMore) {
      nodes.push(
        h(
          "button",
          {
            type: "button",
            class: "btn load-more",
            disabled: loading,
            dataset: { focusKey: "load-more" },
            onclick: more,
          },
          loading ? "Loading…" : "Load more",
        ),
      );
    }
    return nodes;
  }

  function staleBanner(savedAt) {
    const when = savedAt
      ? ` from ${new Date(savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
      : "";
    return h(
      "p",
      { class: "notice notice--stale", role: "status" },
      `You're offline or the connection is poor — showing saved events${when}.`,
    );
  }

  return { render, destroy: () => observer?.disconnect() };
}
