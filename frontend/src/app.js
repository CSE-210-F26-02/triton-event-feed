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
  sortByDistance,
  toggleTag,
} from "./filters.js";
import { createGeo } from "./geo.js";
import { createStore } from "./store.js";
import { createSubscriptions } from "./subscriptions.js";
import { createToaster } from "./toast.js";
import { runInBackground } from "./util.js";
import { createComposeView } from "./views/composeView.js";
import { createDetailView } from "./views/detailView.js";
import { createFilterBar } from "./views/filterBar.js";
import { createGroupFormView } from "./views/groupFormView.js";
import { createListView } from "./views/listView.js";
import { createLoginView } from "./views/loginView.js";
import { createMapView } from "./views/mapView.js";

const $ = (sel) => document.querySelector(sel);

function setUrlParam(key, val) {
  try {
    const u = new URL(window.location.href);
    if (val) u.searchParams.set(key, val);
    else u.searchParams.delete(key);
    history.replaceState(null, "", u.pathname + u.search + u.hash);
  } catch {
    /* non-http test environment */
  }
}

/**
 * Start the app. API base comes from <meta name="cm-api-base"> (default: same origin).
 * @param {{baseUrl?: string}} [opts]
 */
export async function start({
  baseUrl = $('meta[name="cm-api-base"]')?.content ?? "",
} = {}) {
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
    groupRecords: [],
    activeGroupError: null,
    activeGroupUri: null,
    activeGroup: null,
    subscribed: new Set(),
    locating: false,
    tab: "list",
  });

  const writer = () => (atproto.loggedIn ? atproto : devWriter);
  const canEdit = (ev) =>
    Boolean(writer()) && ev.authorDid === writer().did && ev.source !== "ical";

  // --- data loading ---
  let seq = 0;
  async function loadEvents({ append = false } = {}) {
    const mine = ++seq;
    const { filters, cursor, events, activeGroupUri } = store.get();
    const activeFilters = activeGroupUri
      ? { ...EMPTY_FILTERS, group: activeGroupUri }
      : filters;
    store.set({ loading: true, error: null });
    try {
      const { data, stale, savedAt } = await api.listEvents(
        buildEventQuery(activeFilters, { cursor: append ? cursor : null }),
      );
      if (mine !== seq) return;
      const merged = append ? dedupe([...events, ...data.events]) : data.events;
      store.set({
        events: merged,
        cursor: data.cursor ?? null,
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

  async function loadFacets() {
    const [tags, groups, groupRecords] = await Promise.allSettled([
      api.tags(),
      api.groups(),
      api.listGroupRecords(),
    ]);
    store.set({
      tags: tags.status === "fulfilled" ? tags.value.data : [],
      groups: groups.status === "fulfilled" ? groups.value.data : [],
      groupRecords:
        groupRecords.status === "fulfilled" ? groupRecords.value.data : [],
    });
  }

  // --- groups navigation ---
  async function openGroup(uri, fallback = null) {
    setUrlParam("group", uri);
    store.set({
      activeGroupUri: uri,
      activeGroup:
        fallback ?? store.get().groupRecords.find((g) => g.uri === uri) ?? null,
      activeGroupError: null,
      events: [],
      cursor: null,
      tab: "list",
    });
    runInBackground(loadEvents(), "Loading group events");
    try {
      const { data } = await api.getGroup(uri);
      if (store.get().activeGroupUri === uri) {
        store.set({ activeGroup: data, activeGroupError: null });
      }
    } catch (err) {
      if (store.get().activeGroupUri !== uri) return;
      if (fallback) {
        store.set({ activeGroup: fallback });
      } else {
        store.set({
          activeGroupError:
            err?.status === 404
              ? "Group not found."
              : "Could not load this group.",
        });
      }
    }
  }

  function closeGroup() {
    setUrlParam("group", null);
    store.set({
      activeGroupUri: null,
      activeGroup: null,
      activeGroupError: null,
      events: [],
      cursor: null,
    });
    runInBackground(loadEvents(), "Reloading events");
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
    store.set({ filters });
    const refetch = ["tags", "group", "q", "sort"].some((k) => k in patch);
    if (refetch) runInBackground(loadEvents(), "Reloading events");
  }

  const visibleEvents = () => {
    const { events, filters, activeGroupUri } = store.get();
    return !activeGroupUri && filters.nearMe && geo.position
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
  const detail = createDetailView({
    api,
    canEdit,
    toast,
    onEdit: (ev) => compose.open(ev),
    onDelete: (ev) => compose.remove(ev),
    onOpenUri: (uri) => setUrlParam("event", uri),
    onClose: () => setUrlParam("event", null),
    onGroupClick: (uri) => runInBackground(openGroup(uri), "Opening group"),
  });
  const compose = createComposeView({
    getWriter: writer,
    getGroups: () =>
      store.get().groupRecords.filter((g) => g.authorDid === writer()?.did),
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
  const groupForm = createGroupFormView({
    getWriter: writer,
    onCreated: (group) => {
      toast(`Created group “${group.name}”.`);
      store.set({
        groupRecords: [
          ...store.get().groupRecords.filter((g) => g.uri !== group.uri),
          group,
        ],
      });
      runInBackground(openGroup(group.uri, group), "Opening new group");
      setTimeout(() => runInBackground(loadFacets(), "Reloading groups"), 1500);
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
  const list = createListView($("#list"), {
    onLoadMore: () => loadEvents({ append: true }),
  });
  const map = createMapView($("#map"), { onOpen: (uri) => detail.open(uri) });

  async function toggleSubscribe(uri) {
    try {
      await subs.toggle(uri);
    } catch {
      toast("Could not update subscription — check your connection.", {
        kind: "error",
      });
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
    const groupHeader = $("#group-header");
    const filtersEl = $("#filters");
    if (groupHeader) {
      const inGroup = Boolean(s.activeGroupUri);
      groupHeader.hidden = !inGroup;
      if (filtersEl) filtersEl.hidden = inGroup;
      if (inGroup) {
        const g = s.activeGroup;
        groupHeader.replaceChildren(
          ...[
            h(
              "button",
              {
                type: "button",
                class: "btn group-header__back",
                onclick: closeGroup,
              },
              "← All events",
            ),
            h("h2", null, g?.name || s.activeGroupError || "Loading group…"),
            g?.description && h("p", null, g.description),
            g?.authorHandle &&
              h("p", { class: "muted" }, `Created by @${g.authorHandle}`),
          ].filter(Boolean),
        );
      }
    }
    const groupNames = new Map(s.groupRecords.map((g) => [g.uri, g.name]));
    const labeledGroups = s.groups.map((g) => ({
      ...g,
      label: groupNames.get(g.value) ?? g.value,
    }));
    filterBar.render(s.filters, {
      tags: s.tags,
      groups: labeledGroups,
      nearMeBusy: s.locating,
    });
    const shown = visibleEvents();
    list.render({
      events: shown,
      hasMore: Boolean(s.cursor),
      loading: s.loading,
      stale: s.stale,
      savedAt: s.savedAt,
      error: s.error,
      subscribed: s.subscribed,
      onOpen: (uri) => detail.open(uri),
      onToggleSubscribe: toggleSubscribe,
      onGroupClick: (uri) => runInBackground(openGroup(uri), "Opening group"),
      sort: s.filters.sort,
      emptyText: s.activeGroupUri
        ? "No upcoming events in this group yet."
        : undefined,
      activeTags: s.activeGroupUri ? [] : s.filters.tags,
      onTagClick: (tag) => {
        if (store.get().activeGroupUri) {
          setUrlParam("group", null);
          store.set({
            activeGroupUri: null,
            activeGroup: null,
            activeGroupError: null,
            events: [],
            cursor: null,
          });
          changeFilters({ ...EMPTY_FILTERS, tags: [tag] });
          return;
        }
        changeFilters({ tags: toggleTag(store.get().filters.tags, tag) });
      },
    });
    if (s.tab === "map") runInBackground(map.show(shown), "Showing the map");
  }

  function renderAccount() {
    const root = $("#account");
    const canPost = Boolean(writer());
    const items = [];
    if (atproto.loggedIn) {
      items.push(
        h("span", { class: "muted" }, `@${atproto.handle}`),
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
      if (devWriter)
        items.push(
          h(
            "span",
            { class: "badge", title: "Posts go to the local dev index only" },
            "Demo mode",
          ),
        );
      items.push(
        h(
          "button",
          { type: "button", class: "btn", onclick: () => login.open() },
          "Log in",
        ),
      );
    }
    if (canPost)
      items.push(
        h(
          "button",
          { type: "button", class: "btn", onclick: () => groupForm.open() },
          "New group",
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn btn--primary",
            onclick: () => compose.open(),
          },
          "New event",
        ),
      );
    root.replaceChildren(...items);
    render(); // edit rights may have changed
  }

  setupTabs(store);
  store.subscribe((s, prev) => {
    if (s.tab !== prev.tab) showTab(s.tab);
    render();
  });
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
  runInBackground(subs.load(), "Loading subscriptions");
  const params = new URLSearchParams(window.location.search);
  const directGroupUri = params.get("group");
  if (directGroupUri) {
    runInBackground(openGroup(directGroupUri), "Opening the linked group");
  } else {
    runInBackground(loadEvents(), "Loading events");
  }
  const directUri = params.get("event");
  if (directUri) {
    runInBackground(detail.open(directUri), "Opening the linked event");
  }
  registerServiceWorker();
}

function dedupe(events) {
  const seen = new Set();
  return events.filter((e) => !seen.has(e.uri) && seen.add(e.uri));
}

function setupTabs(store) {
  const tabs = [...document.querySelectorAll("[role=tab]")];
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => store.set({ tab: tab.dataset.tab }));
    tab.addEventListener("keydown", (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      const next = tabs[(i + d + tabs.length) % tabs.length];
      next.focus();
      store.set({ tab: next.dataset.tab });
    });
  });
}

function showTab(name) {
  for (const tab of document.querySelectorAll("[role=tab]")) {
    const on = tab.dataset.tab === name;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !on;
  }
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
