import { describe, expect, it, vi } from "vitest";
import {
  DETAIL_OUTCOMES,
  createEventDetailLoader,
  resolveEventResponse,
  withRequestedUri,
} from "../src/views/detail/eventDetailLoader.js";
import { sampleEvent } from "./helpers.js";

/** A well-formed event URI (the sample event's). */
const EVENT_URI = sampleEvent().uri;

/**
 * An error as the API client throws it for an HTTP status.
 * @param {number} status - the HTTP status
 * @returns {Error} - the error, carrying the status
 */
const httpError = (status) => Object.assign(new Error("HTTP"), { status });

describe("withRequestedUri", () => {
  it("keeps the fetched URI, or falls back to the requested one", () => {
    const fetched = sampleEvent();
    expect(withRequestedUri(fetched, "at://other")).toBe(fetched);
    const { uri: _unusedUri, ...withoutUri } = fetched;
    expect(withRequestedUri(withoutUri, EVENT_URI).uri).toBe(EVENT_URI);
  });
});

describe("resolveEventResponse", () => {
  it("shows the fetched event, marking a saved copy as stale", () => {
    const fetched = sampleEvent();
    expect(resolveEventResponse({ data: fetched }, EVENT_URI, null)).toEqual({
      kind: DETAIL_OUTCOMES.event,
      event: fetched,
      stale: false,
      feedCopyShown: false,
    });
    expect(
      resolveEventResponse({ data: fetched, stale: true }, EVENT_URI, fetched),
    ).toMatchObject({ stale: true, feedCopyShown: true });
  });

  it("is missing for 404, 400 or an answer that is not an event", () => {
    for (const response of [
      { error: httpError(404) },
      { error: httpError(400) },
      { data: null },
      { data: "nope" },
      undefined,
    ])
      expect(resolveEventResponse(response, EVENT_URI, null)).toEqual({
        kind: DETAIL_OUTCOMES.missing,
      });
  });

  it("keeps a just-posted (pending) feed copy when the AppView has not indexed it", () => {
    const pendingCopy = sampleEvent({ pending: true });
    expect(
      resolveEventResponse({ error: httpError(404) }, EVENT_URI, pendingCopy),
    ).toEqual({
      kind: DETAIL_OUTCOMES.event,
      event: pendingCopy,
      stale: false,
      feedCopyShown: true,
    });
  });

  it("falls back to the feed copy (stale) on a network error, else a load error", () => {
    const feedCopy = sampleEvent();
    const networkError = { error: new Error("offline") };
    expect(resolveEventResponse(networkError, EVENT_URI, feedCopy)).toEqual({
      kind: DETAIL_OUTCOMES.event,
      event: feedCopy,
      stale: true,
      feedCopyShown: true,
    });
    expect(resolveEventResponse(networkError, EVENT_URI, null)).toEqual({
      kind: DETAIL_OUTCOMES.loadError,
    });
  });
});

describe("createEventDetailLoader", () => {
  it("does not fetch a malformed URI", async () => {
    const api = { getEvent: vi.fn() };
    const load = createEventDetailLoader({ api }).start("not a uri");
    expect(load.isEventUri).toBe(false);
    expect(load.feedCopy).toBeNull();
    expect(await load.outcome).toEqual({ kind: DETAIL_OUTCOMES.missing });
    expect(api.getEvent).not.toHaveBeenCalled();
  });

  it("returns the feed copy at once and the fetched event later", async () => {
    const feedCopy = sampleEvent({ name: "From the feed" });
    const fetched = sampleEvent({ name: "Fetched" });
    const api = { getEvent: vi.fn(async () => ({ data: fetched })) };
    const load = createEventDetailLoader({
      api,
      findEvent: () => feedCopy,
    }).start(EVENT_URI);
    expect(load.isEventUri).toBe(true);
    expect(load.feedCopy).toBe(feedCopy);
    expect(await load.outcome).toMatchObject({
      kind: DETAIL_OUTCOMES.event,
      event: fetched,
      feedCopyShown: true,
    });
    expect(api.getEvent).toHaveBeenCalledWith(EVENT_URI);
  });

  it("treats a missing feed lookup or answer as no copy / not found", async () => {
    const api = { getEvent: vi.fn(async () => undefined) };
    const loader = createEventDetailLoader({
      api,
      findEvent: "not a function",
    });
    const load = loader.start(EVENT_URI);
    expect(load.feedCopy).toBeNull();
    expect(await load.outcome).toEqual({ kind: DETAIL_OUTCOMES.missing });
  });

  it("supersedes an earlier load by a later one or by cancel()", async () => {
    const api = { getEvent: vi.fn(async () => ({ data: sampleEvent() })) };
    const loader = createEventDetailLoader({ api });
    const firstLoad = loader.start(EVENT_URI);
    const secondLoad = loader.start(EVENT_URI);
    expect(await firstLoad.outcome).toEqual({
      kind: DETAIL_OUTCOMES.superseded,
    });
    expect((await secondLoad.outcome).kind).toBe(DETAIL_OUTCOMES.event);
    const cancelledLoad = loader.start(EVENT_URI);
    loader.cancel();
    expect(await cancelledLoad.outcome).toEqual({
      kind: DETAIL_OUTCOMES.superseded,
    });
  });

  it("turns a thrown request into an outcome instead of a rejection", async () => {
    const api = {
      getEvent: vi.fn(async () => {
        throw httpError(404);
      }),
    };
    const load = createEventDetailLoader({ api }).start(EVENT_URI);
    expect(await load.outcome).toEqual({ kind: DETAIL_OUTCOMES.missing });
  });
});
