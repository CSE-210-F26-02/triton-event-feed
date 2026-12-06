import { describe, expect, it, vi } from "vitest";
import {
  EVENT_ROUTE_PREFIX,
  GROUP_ROUTE_PREFIX,
  SUBSCRIPTIONS_ROUTE,
  createRouter,
  eventHash,
  groupHash,
  parseHash,
  shareUrl,
} from "../src/router.js";
import { sampleEvent } from "./helpers.js";

const EVENT_URI = sampleEvent().uri; // at://did:plc:abc/app.communitymap.event/3kabc
const GROUP_URI = sampleEvent().group.uri; // at://did:plc:abc/app.communitymap.group/triton-eats

describe("router.eventHash / parseHash", () => {
  it("builds a readable hash from the record's DID and rkey", () => {
    expect(eventHash(EVENT_URI)).toBe("#/event/did:plc:abc/3kabc");
  });

  it("round-trips, including DIDs that need escaping", () => {
    const didWebEventUri =
      "at://did:web:example.com%3A8080/app.communitymap.event/r1";
    for (const uri of [EVENT_URI, didWebEventUri])
      expect(parseHash(eventHash(uri))).toEqual({ view: "event", uri });
  });

  it("rejects non-event URIs", () => {
    expect(eventHash("at://did:plc:abc/app.bsky.feed.post/1")).toBeNull();
    expect(eventHash("https://example.com")).toBeNull();
  });

  it("maps empty hashes to the list and ignores non-route hashes", () => {
    expect(parseHash("")).toEqual({ view: "list" });
    expect(parseHash("#")).toEqual({ view: "list" });
    expect(parseHash("#main")).toBeNull(); // skip link
  });

  it("treats malformed event routes as not found (uri: null)", () => {
    for (const hash of [
      `${EVENT_ROUTE_PREFIX}garbage`,
      `${EVENT_ROUTE_PREFIX}notadid/3kabc`,
      `${EVENT_ROUTE_PREFIX}did:plc:abc/%E0%A4%A`,
      `${EVENT_ROUTE_PREFIX}did:plc:abc/a/b`,
    ])
      expect(parseHash(hash)).toEqual({ view: "event", uri: null });
  });

  it("shareUrl keeps origin, path and query", () => {
    const location = {
      origin: "https://map.example",
      pathname: "/app/",
      search: "?x=1",
    };
    expect(shareUrl(EVENT_URI, location)).toBe(
      "https://map.example/app/?x=1#/event/did:plc:abc/3kabc",
    );
  });
});

describe("router.groupHash / parseHash (group pages, #17)", () => {
  it("builds a readable hash from the group record's DID and rkey, and round-trips", () => {
    expect(groupHash(GROUP_URI)).toBe(
      `${GROUP_ROUTE_PREFIX}did:plc:abc/triton-eats`,
    );
    expect(parseHash(groupHash(GROUP_URI))).toEqual({
      view: "group",
      uri: GROUP_URI,
    });
  });

  it("rejects URIs that are not groups, and events are not groups", () => {
    expect(groupHash(EVENT_URI)).toBeNull();
    expect(groupHash("not a uri")).toBeNull();
    expect(eventHash(GROUP_URI)).toBeNull();
  });

  it("treats malformed group routes as not found (uri: null)", () => {
    for (const hash of [
      `${GROUP_ROUTE_PREFIX}did:plc:abc`,
      `${GROUP_ROUTE_PREFIX}did:plc:abc/a/b`,
      `${GROUP_ROUTE_PREFIX}not-a-did/key`,
      `${GROUP_ROUTE_PREFIX}did:plc:abc/%E0%A4%A`,
    ])
      expect(parseHash(hash)).toEqual({ view: "group", uri: null });
  });
});

describe("router.createRouter", () => {
  /** Minimal window stand-in with hashchange support. */
  function fakeWindow(hash = "") {
    const hashChangeTarget = new EventTarget();
    const browserWindow = {
      location: {
        pathname: "/",
        search: "",
        get hash() {
          return hash;
        },
        set hash(value) {
          hash = value;
          hashChangeTarget.dispatchEvent(new Event("hashchange"));
        },
      },
      history: {
        pushState: vi.fn(
          (_state, _title, url) =>
            (hash = url.split("#")[1] ? `#${url.split("#")[1]}` : ""),
        ),
      },
      addEventListener: (type, listener) =>
        hashChangeTarget.addEventListener(type, listener),
    };
    return browserWindow;
  }

  it("emits the initial route, event navigations and home", () => {
    const onChange = vi.fn();
    const browserWindow = fakeWindow(eventHash(EVENT_URI));
    const router = createRouter({ win: browserWindow });
    router.start(onChange);
    expect(onChange).toHaveBeenLastCalledWith({
      view: "event",
      uri: EVENT_URI,
    });

    router.home();
    expect(browserWindow.history.pushState).toHaveBeenCalledWith(null, "", "/");
    expect(onChange).toHaveBeenLastCalledWith({ view: "list" });

    router.openEvent(EVENT_URI);
    expect(browserWindow.location.hash).toBe("#/event/did:plc:abc/3kabc");
    expect(router.current()).toEqual({ view: "event", uri: EVENT_URI });
  });

  it("keeps the current route when a non-route hash appears", () => {
    const onChange = vi.fn();
    const browserWindow = fakeWindow(eventHash(EVENT_URI));
    const router = createRouter({ win: browserWindow });
    router.start(onChange);
    browserWindow.location.hash = "#main";
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(router.current().view).toBe("event");
  });

  it("routes #/subscriptions to My subscriptions (#19)", () => {
    const onChange = vi.fn();
    const browserWindow = fakeWindow(SUBSCRIPTIONS_ROUTE);
    const router = createRouter({ win: browserWindow });
    router.start(onChange);
    expect(onChange).toHaveBeenLastCalledWith({ view: "subscriptions" });
    router.home();
    router.openSubscriptions();
    expect(browserWindow.location.hash).toBe(SUBSCRIPTIONS_ROUTE);
    expect(router.current()).toEqual({ view: "subscriptions" });
    const calls = onChange.mock.calls.length;
    router.openSubscriptions(); // already there: re-syncs instead of a no-op
    expect(onChange).toHaveBeenCalledTimes(calls + 1);
  });

  it("navigates to a group's page, and ignores URIs that are not groups", () => {
    const onChange = vi.fn();
    const browserWindow = fakeWindow();
    const router = createRouter({ win: browserWindow });
    router.start(onChange);
    router.openGroup(GROUP_URI);
    expect(browserWindow.location.hash).toBe(groupHash(GROUP_URI));
    expect(router.current()).toEqual({ view: "group", uri: GROUP_URI });
    const calls = onChange.mock.calls.length;
    router.openGroup(GROUP_URI); // already there: re-syncs, so the page reloads
    expect(onChange).toHaveBeenCalledTimes(calls + 1);
    router.openGroup(EVENT_URI);
    expect(browserWindow.location.hash).toBe(groupHash(GROUP_URI));
    expect(onChange).toHaveBeenCalledTimes(calls + 1);
  });

  it("parses only the exact subscriptions hash", () => {
    expect(parseHash(SUBSCRIPTIONS_ROUTE)).toEqual({ view: "subscriptions" });
    expect(parseHash("#/subscriptions/extra")).toBeNull();
  });
});
