/**
 * A small drop-down of actions under a button, used by the detail pane's "Get directions"
 * (#21) and "Add to calendar" (#22).
 *
 * It follows the WAI-ARIA disclosure pattern (a button with aria-expanded that shows a
 * list of links and buttons), not role="menu": a menu role promises arrow-key navigation
 * and application-style focus handling, while these are ordinary links and buttons that
 * Tab, Enter and screen readers already handle. The panel closes on Escape (focus goes
 * back to the button), on a click or focus outside it, and once an item is chosen.
 * @module views/actionMenu
 */

import { createElementTree } from "../dom.js";

/** Class of each item in the panel (links and buttons are styled alike). */
export const ACTION_MENU_ITEM_CLASS = "menu__item";

/**
 * Build one link item that opens in a new tab.
 * @param {string} label - the visible text
 * @param {string} href - where it goes (http(s) only; built by our own link helpers)
 * @returns {HTMLAnchorElement} - the item
 */
export const createMenuLink = (label, href) =>
  createElementTree(
    "a",
    {
      class: ACTION_MENU_ITEM_CLASS,
      href,
      target: "_blank",
      rel: "noopener noreferrer",
    },
    label,
  );

/**
 * Build one button item.
 * @param {string} label - the visible text
 * @param {() => void} onChoose - what it does
 * @returns {HTMLButtonElement} - the item
 */
export const createMenuButton = (label, onChoose) =>
  createElementTree(
    "button",
    { type: "button", class: ACTION_MENU_ITEM_CLASS, onclick: onChoose },
    label,
  );

/**
 * Show or hide the panel and keep the button's aria-expanded in step.
 * @param {HTMLButtonElement} trigger - the button that opens the panel
 * @param {HTMLElement} panel - the item list
 * @param {boolean} open - true to show it
 * @returns {void}
 */
function setPanelOpen(trigger, panel, open) {
  panel.hidden = !open;
  trigger.setAttribute("aria-expanded", String(open));
}

/**
 * Close the panel when the user moves focus outside the menu, or presses Escape in it.
 * (Clicks outside are handled while the panel is open; see createActionMenu.)
 * @param {{container: HTMLElement, trigger: HTMLButtonElement, close: (options?:
 *   {returnFocus?: boolean}) => void}} menu - the menu's parts and its close function
 * @returns {void}
 */
function wireKeyboardDismissal({ container, trigger, close }) {
  container.addEventListener("keydown", (keyEvent) => {
    const isOpen = trigger.getAttribute("aria-expanded") === "true";
    if (keyEvent.key !== "Escape" || !isOpen) return;
    keyEvent.stopPropagation();
    close({ returnFocus: true });
  });
  container.addEventListener("focusout", (focusEvent) => {
    const nextFocus = focusEvent.relatedTarget;
    if (nextFocus && !container.contains(nextFocus)) close();
  });
}

/**
 * Create a button that shows a list of actions below it.
 * @param {{label: string, menuId: string, items: HTMLElement[], slot?: string}}
 *   menuOptions - the button's text, an id for the panel unique on the page, the items
 *   (from createMenuLink / createMenuButton), and an optional data-slot name
 * @returns {HTMLElement} - the menu (button and hidden panel)
 */
export function createActionMenu({ label, menuId, items, slot }) {
  const panel = createElementTree(
    "div",
    { class: "menu__panel", id: menuId, hidden: true },
    items,
  );
  const trigger = createElementTree(
    "button",
    {
      type: "button",
      class: "button",
      "aria-expanded": "false",
      "aria-controls": menuId,
      dataset: slot ? { slot } : null,
    },
    label,
  );
  const container = createElementTree("div", { class: "menu" }, trigger, panel);
  // Listening on the document only while open: menus are re-rendered often, and a
  // listener left behind would keep every old menu alive.
  const closeOnOutsideClick = (clickEvent) => {
    if (!container.contains(clickEvent.target)) close();
  };
  const open = () => {
    setPanelOpen(trigger, panel, true);
    container.ownerDocument.addEventListener("click", closeOnOutsideClick);
    panel.querySelector(`.${ACTION_MENU_ITEM_CLASS}`)?.focus();
  };
  const close = ({ returnFocus = false } = {}) => {
    setPanelOpen(trigger, panel, false);
    container.ownerDocument.removeEventListener("click", closeOnOutsideClick);
    if (returnFocus) trigger.focus();
  };
  trigger.addEventListener("click", () => (panel.hidden ? open() : close()));
  for (const item of items) item.addEventListener("click", () => close());
  wireKeyboardDismissal({ container, trigger, close });
  return container;
}
