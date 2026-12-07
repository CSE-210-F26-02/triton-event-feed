/**
 * src/views/offlineBanner.js and src/views/connectionRequired.js: the offline banner,
 * and the page root's connection mark that dims the buttons needing a connection (#30).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  PAGE_CONNECTION_STATES,
  REQUIRES_CONNECTION_DATASET,
  markPageConnection,
} from "../src/views/connectionRequired.js";
import {
  OFFLINE_BANNER_MESSAGE,
  OFFLINE_WRITE_ACTIONS_NOTE,
  createOfflineBanner,
} from "../src/views/offlineBanner.js";

const STYLESHEET = readFileSync(resolve(__dirname, "../styles.css"), "utf8");
const PAGE_HTML = readFileSync(resolve(__dirname, "../index.html"), "utf8");

describe("createOfflineBanner", () => {
  let bannerElement;
  beforeEach(() => {
    bannerElement = document.createElement("p");
    bannerElement.hidden = true;
  });

  it("says the events are saved copies and that writing needs a connection", () => {
    createOfflineBanner(bannerElement);
    expect(bannerElement.textContent).toBe(
      `${OFFLINE_BANNER_MESSAGE} ${OFFLINE_WRITE_ACTIONS_NOTE}`,
    );
    expect(OFFLINE_BANNER_MESSAGE).toBe(
      "You're offline — showing saved events.",
    );
  });

  it("shows while offline and hides once back online", () => {
    const banner = createOfflineBanner(bannerElement);
    banner.render(false);
    expect(bannerElement.hidden).toBe(false);
    banner.render(true);
    expect(bannerElement.hidden).toBe(true);
  });

  it("refuses a missing element", () => {
    expect(() => createOfflineBanner(null)).toThrow(TypeError);
  });

  it("has a hidden status region in the page, announced when it appears", () => {
    document.body.innerHTML = PAGE_HTML;
    const pageBanner = document.querySelector("#offline-banner");
    expect(pageBanner.getAttribute("role")).toBe("status");
    expect(pageBanner.hidden).toBe(true);
  });
});

describe("markPageConnection", () => {
  it("marks the page root online or offline", () => {
    const pageRoot = document.createElement("html");
    markPageConnection(pageRoot, false);
    expect(pageRoot.dataset.connection).toBe(PAGE_CONNECTION_STATES.offline);
    markPageConnection(pageRoot, true);
    expect(pageRoot.dataset.connection).toBe(PAGE_CONNECTION_STATES.online);
  });

  it("does nothing without a page root", () => {
    expect(() => markPageConnection(null, false)).not.toThrow();
  });

  it("matches the stylesheet rule that dims the marked buttons offline", () => {
    const markedButton = document.createElement("button");
    Object.assign(markedButton.dataset, REQUIRES_CONNECTION_DATASET);
    expect(markedButton.hasAttribute("data-requires-connection")).toBe(true);
    expect(STYLESHEET).toContain(
      `:root[data-connection="${PAGE_CONNECTION_STATES.offline}"] [data-requires-connection]`,
    );
  });
});
