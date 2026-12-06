import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createActionMenu,
  createMenuButton,
  createMenuLink,
} from "../src/views/actionMenu.js";

const MENU_ID = "test-menu";

/**
 * A menu with one link and one button, attached to the page.
 * @returns {{menu: HTMLElement, trigger: HTMLButtonElement, panel: HTMLElement,
 *   link: HTMLAnchorElement, button: HTMLButtonElement, onChoose: Function}} - its parts
 */
function setUp() {
  const onChoose = vi.fn();
  const link = createMenuLink("Google Maps", "https://maps.example/");
  const button = createMenuButton("Copy coordinates", onChoose);
  const menu = createActionMenu({
    label: "Get directions",
    menuId: MENU_ID,
    items: [link, button],
    slot: "directions",
  });
  const outside = document.createElement("button");
  document.body.append(menu, outside);
  return {
    menu,
    trigger: menu.querySelector("[data-slot=directions]"),
    panel: menu.querySelector(`#${MENU_ID}`),
    link,
    button,
    onChoose,
    outside,
  };
}

afterEach(() => document.body.replaceChildren());

describe("createMenuLink / createMenuButton", () => {
  it("opens links in a new tab without giving it access to this page", () => {
    const link = createMenuLink("OSM", "https://osm.example/");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.className).toBe("menu__item");
  });

  it("makes buttons that do not submit forms", () => {
    const onChoose = vi.fn();
    const button = createMenuButton("Copy", onChoose);
    expect(button.type).toBe("button");
    button.click();
    expect(onChoose).toHaveBeenCalledOnce();
  });
});

describe("createActionMenu", () => {
  it("starts closed, with the button describing its panel", () => {
    const { trigger, panel } = setUp();
    expect(panel.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBe(MENU_ID);
    expect(trigger.textContent).toBe("Get directions");
  });

  it("opens on click, focusing the first item, and closes on a second click", () => {
    const { trigger, panel, link } = setUp();
    trigger.click();
    expect(panel.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(link);
    trigger.click();
    expect(panel.hidden).toBe(true);
  });

  it("closes once an item is chosen", () => {
    const { trigger, panel, button, onChoose } = setUp();
    trigger.click();
    button.click();
    expect(onChoose).toHaveBeenCalledOnce();
    expect(panel.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape and gives focus back to its button", () => {
    const { trigger, panel, link } = setUp();
    trigger.click();
    link.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it("lets Escape through while closed (e.g. to close a dialog around it)", () => {
    const { menu, trigger } = setUp();
    const outerListener = vi.fn();
    document.body.addEventListener("keydown", outerListener);
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(outerListener).toHaveBeenCalledOnce();
    document.body.removeEventListener("keydown", outerListener);
    expect(menu.isConnected).toBe(true);
  });

  it("closes on a click outside, and stops listening once closed", () => {
    const { trigger, panel, outside } = setUp();
    const removeSpy = vi.spyOn(document, "removeEventListener");
    trigger.click();
    outside.click();
    expect(panel.hidden).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith("click", expect.any(Function));
    removeSpy.mockRestore();
  });

  it("stays open for a click inside its panel that is not an item", () => {
    const { trigger, panel } = setUp();
    trigger.click();
    panel.click();
    expect(panel.hidden).toBe(false);
  });

  it("closes when focus moves outside it, but not within it", () => {
    const { trigger, panel, link, button, outside } = setUp();
    trigger.click();
    link.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: button }),
    );
    expect(panel.hidden).toBe(false);
    button.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }),
    );
    expect(panel.hidden).toBe(true);
  });
});
