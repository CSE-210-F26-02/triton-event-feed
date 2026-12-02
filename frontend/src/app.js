/**
 * Application entry: wires store, API, views, writers and subscriptions together.
 * @module app
 */
import { createApi } from "./api.js";
import { createAtprotoWriter } from "./atproto.js";
import { createDevWriter } from "./devWriter.js";
import { h } from "./dom.js";
import {
  EMPTY_FILTERS,
  buildEventQuery,
  filterEventsByDate,
  matchesSearchChoice,
  sortByDistance,
  toggleTag,
} from "./filters.js";
import { createGeo } from "./geo.js";
import { createStore } from "./store.js";
import { createSubscriptions } from "./subscriptions.js";
import { createToaster } from "./toast.js";
import { getStorage, runInBackground, storageGet, storageSet } from "./util.js";
import { createComposeView } from "./views/composeView.js";
import {
  createDateFilter,
  readDateSelection,
  writeDateSelection,
} from "./views/dateFilter.js";
import { createDetailView } from "./views/detailView.js";
import { createFilterBar } from "./views/filterBar.js";
import { createListView } from "./views/listView.js";
import { createLoginView } from "./views/loginView.js";
import { createMapView } from "./views/mapView.js";

const $ = (sel) => document.querySelector(sel);

function initializeTheme() {
  const toggle = $("#theme-toggle");
  if (!toggle) return;
  const storage = getStorage("localStorage");
  const key = "cm:theme";
  const system = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
  let saved = storageGet(storage, key);
  if (saved !== "light" && saved !== "dark") saved = null;

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    toggle.setAttribute("aria-pressed", String(theme === "dark"));
    $('meta[name="theme-color"]').content =
      theme === "dark" ? "#111b29" : "#ffffff";
  }

  apply(saved ?? (system?.matches ? "dark" : "light"));
  system?.addEventListener("change", ({ matches }) => {
    if (!saved) apply(matches ? "dark" : "light");
  });
  toggle.addEventListener("click", () => {
    saved =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    storageSet(storage, key, saved);
    apply(saved);
  });
}

function updateUrl(updateParams) {
  try {
    const u = new URL(window.location.href);
    updateParams(u.searchParams);
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  } catch {
    /* non-http test environment */
  }
}

function setEventUrl(uri) {
  updateUrl((params) => {
    if (uri) params.set("event", uri);
    else params.delete("event");
  });
}

/**
 * Start the app. API base comes from <meta name="cm-api-base"> (default: same origin).
 * @param {{baseUrl?: string}} [opts]
 */
export async function start({
  baseUrl = $('meta[name="cm-api-base"]')?.content ?? "",
} = {}) {
  initializeTheme();
  const api = createApi({ baseUrl });
  const toast = createToaster($("#toasts"));
  const geo = createGeo();
  const atproto = createAtprotoWriter();
  let devWriter = null;
  const store = createStore({
    config: null,
    filters: { ...EMPTY_FILTERS },
    events: [],
    cursor: null,
    loading: false,
    stale: false,
    savedAt: null,
    error: null,
    tags: [],
    groups: [],
    subscribed: new Set(),
    locating: false,
    dateFilter: readDateSelection(new URLSearchParams(window.location.search)),
  });

  const writer = () => (atproto.loggedIn ? atproto : devWriter);
  const canEdit = (ev) =>
    Boolean(writer()) && ev.authorDid === writer().did && ev.source !== "ical";

  // --- data loading ---
  let seq = 0;
  async function loadEvents({ append = false } = {}) {
    const mine = ++seq;
    const { filters, cursor, events, dateFilter } = store.get();
    const searchType = filters.searchChoice?.type;
    store.set({ loading: true, error: null });
    try {
      let nextCursor = append ? cursor : null;
      let merged = append ? [...events] : [];
      let stale = false;
      let savedAt = null;
      const seenCursors = new Set();
      do {
        const response = await api.listEvents(
          buildEventQuery(filters, { cursor: nextCursor }),
        );
        if (mine !== seq) return;
        merged.push(
          ...response.data.events.filter((event) =>
            matchesSearchChoice(event, filters.searchChoice),
          ),
        );
        nextCursor = response.data.cursor ?? null;
        stale ||= response.stale;
        savedAt = response.savedAt ?? savedAt;
        if (searchType === "event" && merged.length) {
          nextCursor = null;
          break;
        }
        if (
          (!dateFilter && searchType !== "event" && searchType !== "place") ||
          !nextCursor
        )
          break;
        if (seenCursors.has(nextCursor))
          throw new Error("Repeated event cursor");
        seenCursors.add(nextCursor);
      } while (nextCursor);
      store.set({
        events: dedupe(merged),
        cursor: nextCursor,
        stale,
        savedAt: savedAt ?? null,
        loading: false,
      });
    } catch (err) {
      if (mine !== seq) return;
      store.set({
        loading: false,
        error: err.offline
          ? "You're offline and no saved events are available yet."
          : "Could not load events. Please try again.",
      });
    }
  }

  async function loadCalendarEvents(firstDay, nextMonth) {
    const { filters } = store.get();
    const params = buildEventQuery(filters, { limit: 100 });
    // Use a UTC window that covers the full Pacific month. The calendar
    // checks exact day boundaries, and the API keeps its usual expiry cutoff
    // for months that have already started.
    const monthStart = `${firstDay}T00:00:00Z`;
    if (Date.parse(monthStart) > Date.now()) params.after = monthStart;
    params.before = `${nextMonth}T12:00:00Z`;
    const events = [];
    const seen = new Set();
    let cursor = null;
    do {
      seen.add(cursor);
      const { data } = await api.listEvents({ ...params, cursor });
      events.push(...data.events);
      cursor = data.cursor;
    } while (cursor && !seen.has(cursor));
    return events.filter((event) =>
      matchesSearchChoice(event, filters.searchChoice),
    );
  }

  async function loadFacets() {
    const [tags, groups] = await Promise.allSettled([api.tags(), api.groups()]);
    store.set({
      tags: tags.status === "fulfilled" ? tags.value.data : [],
      groups: groups.status === "fulfilled" ? groups.value.data : [],
    });
  }

  // --- filters ---
  async function changeFilters(patch) {
    const filters = { ...store.get().filters, ...patch };
    if (patch.nearMe && !geo.position) {
      store.set({ locating: true });
      try {
        await geo.request();
      } catch (err) {
        toast(err.message, { kind: "error" });
        filters.nearMe = false;
      }
      store.set({ locating: false });
    }
    if (!filters.nearMe) geo.clear();
    if ("q" in patch) {
      listRoot.scrollTop = 0;
    }
    store.set({ filters });
    const refetch = ["tags", "group", "q", "sort"].some((k) => k in patch);
    if (refetch) runInBackground(loadEvents(), "Reloading events");
  }

  const visibleEvents = () => {
    const { events: allEvents, filters, dateFilter } = store.get();
    const events = filterEventsByDate(allEvents, dateFilter).filter((event) =>
      matchesSearchChoice(event, filters.searchChoice),
    );
    return filters.nearMe && geo.position
      ? sortByDistance(events, geo.position)
      : events;
  };

  // --- views ---
  const subs = createSubscriptions({
    api,
    toast,
    onChange: (subscribed) => store.set({ subscribed }),
    onNotification: (n) => applyNotification(n),
  });
  const listRoot = $("#list");
  const eventsHeading = $("#events-heading");
  const dateFilterRoot = $("#event-date-filter");
  const quickPicksRoot = $("#date-quick-picks");
  const backButton = $("#events-back");
  let listPosition = null;
  const findCard = (uri) =>
    [...listRoot.querySelectorAll("[data-uri]")].find(
      (card) => card.dataset.uri === uri,
    );
  const cardOffset = (card) =>
    card.getBoundingClientRect().top - listRoot.getBoundingClientRect().top;

  const detail = createDetailView({
    root: $("#event-detail"),
    api,
    canEdit,
    onToggleSubscribe: toggleSubscribe,
    onEdit: (ev) => compose.open(ev),
    onDelete: (ev) => compose.remove(ev),
    onOpenUri: (uri) => {
      if (!listPosition) {
        const card = findCard(uri);
        listPosition = {
          uri,
          scrollTop: listRoot.scrollTop,
          offset: card ? cardOffset(card) : null,
        };
      }
      listRoot.hidden = true;
      quickPicksRoot.hidden = true;
      backButton.hidden = false;
      setEventUrl(uri);
    },
    onClose: () => {
      listRoot.hidden = false;
      quickPicksRoot.hidden = false;
      backButton.hidden = true;
      if (listPosition) {
        const { uri, scrollTop, offset } = listPosition;
        const card = findCard(uri);
        listRoot.scrollTop = scrollTop;
        if (card && offset !== null) {
          listRoot.scrollTop += cardOffset(card) - offset;
        }
        const focusTarget =
          card?.querySelector(".card__title button") ?? eventsHeading;
        focusTarget.focus({ preventScroll: true });
        listPosition = null;
      }
      setEventUrl(null);
    },
  });
  backButton.addEventListener("click", () => {
    detail.close();
    map.restoreOverview();
  });
  const compose = createComposeView({
    getWriter: writer,
    geo,
    toast,
    onSaved: () => {
      toast("Event saved. It can take a few seconds to appear.");
      setTimeout(() => {
        runInBackground(loadEvents(), "Reloading events");
        runInBackground(loadFacets(), "Reloading tags and groups");
      }, 1500);
    },
    onDeleted: (uri) => {
      toast("Event deleted.");
      store.set({ events: store.get().events.filter((e) => e.uri !== uri) });
    },
  });
  const login = createLoginView({
    login: (id, pw) => atproto.login(id, pw),
    onLoggedIn: renderAccount,
  });
  const filterBar = createFilterBar($("#filters"), {
    onChange: changeFilters,
    geoSupported: geo.supported,
  });
  const datePicker = createDateFilter(dateFilterRoot, {
    quickPicksRoot,
    loadMonthEvents: (firstDay, nextMonth) =>
      loadCalendarEvents(firstDay, nextMonth).catch(() => store.get().events),
    onChange: (dateFilter) => {
      updateUrl((params) => writeDateSelection(params, dateFilter));
      listRoot.scrollTop = 0;
      store.set({ dateFilter, loading: true });
      runInBackground(loadEvents(), "Loading events for the selected dates");
    },
  });
  const list = createListView(listRoot, {
    onLoadMore: () => loadEvents({ append: true }),
  });
  const map = createMapView($("#map"), {
    onSelect: (uri) => {
      runInBackground(detail.open(uri), "Opening the map event");
      if (globalThis.matchMedia?.("(max-width: 47.99rem)").matches) {
        eventsHeading.scrollIntoView({ block: "nearest" });
      }
    },
  });
  let lastMappedEvents;
  let lastMappedDates;
  const pendingSubscriptions = new Set();

  async function toggleSubscribe(uri) {
    if (pendingSubscriptions.has(uri)) return;
    pendingSubscriptions.add(uri);
    try {
      await subs.toggle(uri);
    } catch {
      toast("Could not update subscription — check your connection.", {
        kind: "error",
      });
    } finally {
      pendingSubscriptions.delete(uri);
    }
  }

  async function applyNotification(n) {
    const { events } = store.get();
    if (n.kind === "deleted" || n.kind === "expired") {
      store.set({ events: events.filter((e) => e.uri !== n.eventUri) });
    } else if (
      n.kind === "updated" &&
      events.some((e) => e.uri === n.eventUri)
    ) {
      try {
        const { data } = await api.getEvent(n.eventUri);
        store.set({
          events: store
            .get()
            .events.map((e) => (e.uri === data.uri ? data : e)),
        });
      } catch {
        /* keep old copy */
      }
    }
  }

  function render() {
    const s = store.get();
    const shown = visibleEvents();
    detail.renderSubscriptions(s.subscribed);
    datePicker.render(s.dateFilter);
    filterBar.render(s.filters, {
      tags: s.tags,
      groups: s.groups,
      events: shown,
      nearMeBusy: s.locating,
    });
    list.render({
      events: shown,
      hasMore: Boolean(s.cursor),
      loading: s.loading,
      stale: s.stale,
      savedAt: s.savedAt,
      error: s.error,
      activeTags: s.filters.tags,
      subscribed: s.subscribed,
      onOpen: (uri) => {
        map.focusEvent(uri);
        return detail.open(uri);
      },
      onTagClick: (tag) =>
        changeFilters({ tags: toggleTag(store.get().filters.tags, tag) }),
      onToggleSubscribe: toggleSubscribe,
      sort: s.filters.sort,
    });
    if (lastMappedEvents !== s.events || lastMappedDates !== s.dateFilter) {
      lastMappedEvents = s.events;
      lastMappedDates = s.dateFilter;
      runInBackground(map.show(shown), "Showing the map");
    }
  }

  function renderAccount() {
    const root = $("#account");
    const themeToggle = $("#theme-toggle");
    const canPost = Boolean(writer());
    const items = [];
    if (atproto.loggedIn) {
      items.push(h("span", { class: "muted" }, `@${atproto.handle}`));
    } else if (devWriter) {
      items.push(
        h(
          "span",
          { class: "badge", title: "Posts go to the local dev index only" },
          "Demo mode",
        ),
      );
    }
    if (themeToggle) items.push(themeToggle);
    if (atproto.loggedIn) {
      items.push(
        h(
          "button",
          {
            type: "button",
            class: "btn",
            onclick: async () => {
              await atproto.logout();
              renderAccount();
            },
          },
          "Log out",
        ),
      );
    } else {
      items.push(
        h(
          "button",
          {
            type: "button",
            class: "btn btn--gold",
            onclick: () => login.open(),
          },
          "Log in",
        ),
      );
    }
    if (canPost)
      items.push(
        h(
          "button",
          {
            type: "button",
            class: "btn btn--primary",
            onclick: () => compose.open(),
          },
          "Create event",
        ),
      );
    root.replaceChildren(...items);
    render(); // edit rights may have changed
  }

  store.subscribe(render);
  window.addEventListener("online", () => {
    if (store.get().stale || store.get().error)
      runInBackground(loadEvents(), "Reloading events");
    subs.reconnectNow();
  });

  try {
    const { data } = await api.config();
    store.set({ config: data });
    if (data?.devMode) devWriter = createDevWriter({ api });
  } catch {
    /* offline with nothing cached: read-only */
  }
  renderAccount();
  runInBackground(loadFacets(), "Loading tags and groups");
  runInBackground(loadEvents(), "Loading events");
  runInBackground(subs.load(), "Loading subscriptions");
  const directUri = new URLSearchParams(window.location.search).get("event");
  if (directUri)
    runInBackground(detail.open(directUri), "Opening the linked event");
  registerServiceWorker();
}

function dedupe(events) {
  const seen = new Set();
  return events.filter((e) => !seen.has(e.uri) && seen.add(e.uri));
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").catch(() => {
    /* offline support is best-effort */
  });
}

if (
  typeof window !== "undefined" &&
  !globalThis.__CM_NO_AUTOSTART__ &&
  document.querySelector("#list")
) {
  runInBackground(start(), "Starting the app");
}
