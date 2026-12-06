import { describe, expect, it, vi } from "vitest";
import {
  DETAIL_TITLE_ID,
  renderDetailTitle,
  renderLoadError,
  renderLoadingNotice,
  renderNotFound,
  renderToolbar,
} from "../src/views/detail/detailPages.js";

/** An event URI for the toolbar's Copy link button. */
const EVENT_URI = "at://did:plc:abc/app.communitymap.event/1";

/**
 * The buttons of an element, by their text.
 * @param {HTMLElement} element - where to look
 * @returns {Record<string, HTMLButtonElement>} - text -> button
 */
const buttonsByText = (element) =>
  Object.fromEntries(
    [...element.querySelectorAll("button")].map((button) => [
      button.textContent,
      button,
    ]),
  );

describe("renderToolbar", () => {
  it("has Back, and Copy link only with an event and a copy handler", () => {
    const onClose = vi.fn();
    const onCopyLink = vi.fn();
    const buttons = buttonsByText(
      renderToolbar({ onClose, onCopyLink }, EVENT_URI),
    );
    buttons["← Back"].click();
    buttons["Copy link"].click();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onCopyLink).toHaveBeenCalledWith(EVENT_URI);
    expect(Object.keys(buttonsByText(renderToolbar({ onCopyLink })))).toEqual([
      "← Back",
    ]);
    expect(Object.keys(buttonsByText(renderToolbar({}, EVENT_URI)))).toEqual([
      "← Back",
    ]);
  });

  it("names the Back button without its arrow, for screen readers", () => {
    const back = buttonsByText(renderToolbar())["← Back"];
    expect(back.querySelector('[aria-hidden="true"]').textContent).toBe("← ");
  });

  it("survives no handlers at all", () => {
    expect(() =>
      buttonsByText(renderToolbar())["← Back"].click(),
    ).not.toThrow();
  });
});

describe("renderDetailTitle and renderLoadingNotice", () => {
  it("both carry the focusable title id", () => {
    const title = renderDetailTitle("Taco Tuesday");
    expect(title.id).toBe(DETAIL_TITLE_ID);
    expect(title.getAttribute("tabindex")).toBe("-1");
    expect(title.textContent).toBe("Taco Tuesday");
    const loading = renderLoadingNotice();
    expect(loading.id).toBe(DETAIL_TITLE_ID);
    expect(loading.getAttribute("role")).toBe("status");
    expect(loading.textContent).toBe("Loading event…");
  });
});

describe("renderNotFound", () => {
  it("explains the missing event and offers to browse all events", () => {
    const onClose = vi.fn();
    const page = renderNotFound({ onClose });
    expect(page.getAttribute("aria-labelledby")).toBe(DETAIL_TITLE_ID);
    expect(page.querySelector("h2").textContent).toBe("Event not found");
    buttonsByText(page)["Browse all events"].click();
    expect(onClose).toHaveBeenCalledOnce();
    expect(() =>
      buttonsByText(renderNotFound())["Browse all events"].click(),
    ).not.toThrow();
  });
});

describe("renderLoadError", () => {
  it("alerts the failure and offers to try again", () => {
    const onRetry = vi.fn();
    const page = renderLoadError({ onRetry });
    expect(page.querySelector("h2").textContent).toBe(
      "Could not load this event",
    );
    expect(page.querySelector("[role=alert]").textContent).toBe(
      "Check your connection and try again.",
    );
    buttonsByText(page)["Try again"].click();
    expect(onRetry).toHaveBeenCalledOnce();
    expect(() =>
      buttonsByText(renderLoadError())["Try again"].click(),
    ).not.toThrow();
  });
});
