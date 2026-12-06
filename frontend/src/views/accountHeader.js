/**
 * The account area of the page header: who is logged in, and the buttons that go with
 * it (Log in / Log out, My subscriptions, Create event, and a "Demo mode" badge).
 *
 * It only draws; what each button does is passed in, so this view knows nothing about
 * login methods, the router or the compose form.
 * @module views/accountHeader
 */
import { createElementTree } from "../dom.js";

/** Tooltip of the badge shown while posting goes to the local dev index. */
const DEMO_MODE_TITLE = "Posts go to the local dev index only";

/**
 * @typedef {object} AccountHeaderState
 * @property {{did: string, handle?: string|null}|null} account - the logged-in
 *   account, or null when logged out
 * @property {boolean} isDemoMode - true when logged-out users can post to the dev index
 * @property {boolean} canPost - true when "Create event" should be offered
 */

/**
 * @typedef {object} AccountHeaderActions
 * @property {() => void} onLogin - opens the login dialog
 * @property {() => (void|Promise<void>)} onLogout - logs the account out
 * @property {() => void} onCompose - opens the "Create event" form
 * @property {() => void} onOpenSubscriptions - opens the My subscriptions page (#19)
 */

/**
 * A header button.
 * @param {string} label - the button text
 * @param {string} className - its CSS classes, e.g. "button button--primary"
 * @param {() => void} onClick - what pressing it does
 * @param {object} [extraProps] - more attributes, e.g. {dataset: {...}}
 * @returns {HTMLButtonElement} - the button
 */
const headerButton = (label, className, onClick, extraProps = {}) =>
  createElementTree(
    "button",
    { type: "button", class: className, onclick: onClick, ...extraProps },
    label,
  );

/**
 * Header items while logged in: the handle, My subscriptions and Log out.
 * My subscriptions is a real <button> like every other header action, so it styles,
 * wraps and behaves like one; the page still has a shareable route.
 * @param {{did: string, handle?: string|null}} account - the logged-in account
 * @param {AccountHeaderActions} actions - what the buttons do
 * @returns {HTMLElement[]} - the items, in display order
 */
function loggedInItems(account, actions) {
  return [
    createElementTree(
      "span",
      { class: "muted" },
      `@${account.handle ?? account.did}`,
    ),
    headerButton("My subscriptions", "button", actions.onOpenSubscriptions, {
      dataset: { action: "my-subscriptions" },
    }),
    headerButton("Log out", "button", actions.onLogout),
  ];
}

/**
 * Header items while logged out: the demo badge (in demo mode) and Log in.
 * @param {boolean} isDemoMode - whether to show the "Demo mode" badge
 * @param {AccountHeaderActions} actions - what the buttons do
 * @returns {HTMLElement[]} - the items, in display order
 */
function loggedOutItems(isDemoMode, actions) {
  const items = [];
  if (isDemoMode)
    items.push(
      createElementTree(
        "span",
        { class: "badge", title: DEMO_MODE_TITLE },
        "Demo mode",
      ),
    );
  items.push(headerButton("Log in", "button button--gold", actions.onLogin));
  return items;
}

/**
 * Build every item of the account area for one state.
 * @param {AccountHeaderState} state - who is logged in and what they may do
 * @param {AccountHeaderActions} actions - what the buttons do
 * @returns {HTMLElement[]} - the items, in display order
 */
export function accountHeaderItems(state, actions) {
  const items = state.account
    ? loggedInItems(state.account, actions)
    : loggedOutItems(state.isDemoMode, actions);
  if (state.canPost)
    items.push(
      headerButton("Create event", "button button--primary", actions.onCompose),
    );
  return items;
}

/**
 * Create the account header view.
 * @param {Element} root - the header element to fill (#account)
 * @param {{getState: () => AccountHeaderState, themeToggle?: HTMLElement|null} &
 *   AccountHeaderActions} dependencies - where the current state comes from, the theme
 *   button to keep in the area (#13), and what the buttons do
 * @returns {{render(): void}} - render redraws the area for the current state
 */
export function createAccountHeader(
  root,
  { getState, themeToggle = null, ...actions },
) {
  if (!root) throw new TypeError("createAccountHeader needs a root element");
  return {
    render() {
      root.replaceChildren(
        ...withThemeToggle(
          accountHeaderItems(getState(), actions),
          themeToggle,
        ),
      );
    },
  };
}

/**
 * Put the theme button (#13) among the header items: after the account name and badges,
 * before the first button, as the redesign places it.
 * @param {HTMLElement[]} items - the account items, from accountHeaderItems
 * @param {HTMLElement|null} themeToggle - the theme button, when the page has one
 * @returns {HTMLElement[]} - the items with the theme button in place
 */
export function withThemeToggle(items, themeToggle) {
  if (!themeToggle) return items;
  const firstButton = items.findIndex((item) => item.tagName === "BUTTON");
  const position = firstButton === -1 ? items.length : firstButton;
  return [...items.slice(0, position), themeToggle, ...items.slice(position)];
}
