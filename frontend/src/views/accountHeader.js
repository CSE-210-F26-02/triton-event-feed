/**
 * The account area of the page header: who is logged in (their avatar and handle), and
 * the buttons that go with it (Log in / Log out, My subscriptions, New group, Create
 * event), plus a "Demo mode" badge and, for an app-password session, a "Dev login"
 * badge (#3).
 *
 * It only draws; what each button does is passed in, so this view knows nothing about
 * login methods, the router or the compose form.
 * @module views/accountHeader
 */
import { createElementTree } from "../dom.js";
import { REQUIRES_CONNECTION_DATASET } from "./connectionRequired.js";

/** Tooltip of the badge shown while posting goes to the local dev index. */
const DEMO_MODE_TITLE = "Posts go to the local dev index only";

/** Badge and tooltip shown while logged in with an app password (#3). */
export const DEV_LOGIN_LABEL = "Dev login";
export const DEV_LOGIN_TITLE =
  "Logged in with an app password: a temporary developer login until Bluesky login (OAuth) replaces it";

/**
 * @typedef {object} AccountHeaderState
 * @property {{did: string, handle?: string|null}|null} account - the logged-in
 *   account, or null when logged out
 * @property {string|null} [avatarUrl] - the account's profile picture, when known
 * @property {boolean} [isDevLogin] - true when the session is an app-password login
 * @property {boolean} isDemoMode - true when logged-out users can post to the dev index
 * @property {boolean} [canPost] - true when the visitor can post: "New group" is
 *   offered only then ("Create event" is always offered, and asks to log in first)
 */

/**
 * @typedef {object} AccountHeaderActions
 * @property {() => void} onLogin - opens the login dialog
 * @property {() => (void|Promise<void>)} onLogout - logs the account out
 * @property {() => void} onCompose - opens the "Create event" form (or, while it
 *   cannot post, asks to log in first)
 * @property {() => void} [onCreateGroup] - opens the "New group" form (#17)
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
 * The account's picture: its avatar, or (while none is known) a circle with the
 * handle's first letter. The letter comes from CSS (data-initial), so it is not part
 * of the header's text; the handle next to it already names the account.
 * @param {{did: string, handle?: string|null}} account - the logged-in account
 * @param {string|null|undefined} avatarUrl - the avatar's URL, when known
 * @returns {HTMLElement} - an <img>, or the placeholder <span>
 */
function accountPicture(account, avatarUrl) {
  if (!avatarUrl) return initialPicture(account);
  return createElementTree("img", {
    class: "avatar",
    src: avatarUrl,
    alt: "",
    width: "28",
    height: "28",
    referrerpolicy: "no-referrer",
    // The profile named an avatar but the file didn't load: show the letter instead.
    onerror: (event) =>
      event.currentTarget.replaceWith(initialPicture(account)),
  });
}

/**
 * The placeholder picture: a circle with the handle's first letter (from CSS).
 * @param {{did: string, handle?: string|null}} account - the logged-in account
 * @returns {HTMLSpanElement} - the placeholder
 */
function initialPicture(account) {
  const name = account.handle ?? account.did;
  return createElementTree("span", {
    class: "avatar avatar--initial",
    "aria-hidden": "true",
    dataset: { initial: name.charAt(0).toUpperCase() },
  });
}

/**
 * Header items while logged in: the avatar and handle, a "Dev login" badge for an
 * app-password session, My subscriptions and Log out.
 * My subscriptions is a real <button> like every other header action, so it styles,
 * wraps and behaves like one; the page still has a shareable route.
 * @param {AccountHeaderState} state - the logged-in state (account is set)
 * @param {AccountHeaderActions} actions - what the buttons do
 * @returns {HTMLElement[]} - the items, in display order
 */
function loggedInItems({ account, avatarUrl, isDevLogin }, actions) {
  const items = [
    createElementTree(
      "span",
      { class: "account-identity muted" },
      accountPicture(account, avatarUrl),
      `@${account.handle ?? account.did}`,
    ),
  ];
  if (isDevLogin)
    items.push(
      createElementTree(
        "span",
        { class: "badge", title: DEV_LOGIN_TITLE, dataset: { devLogin: "" } },
        DEV_LOGIN_LABEL,
      ),
    );
  items.push(
    headerButton("My subscriptions", "button", actions.onOpenSubscriptions, {
      dataset: { action: "my-subscriptions" },
    }),
    headerButton("Log out", "button", actions.onLogout),
  );
  return items;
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
 * Build every item of the account area for one state. Create event is always offered:
 * a visitor who cannot post yet is asked to log in when they press it (see app.js).
 * @param {AccountHeaderState} state - who is logged in
 * @param {AccountHeaderActions} actions - what the buttons do
 * @returns {HTMLElement[]} - the items, in display order
 */
export function accountHeaderItems(state, actions) {
  const items = state.account
    ? loggedInItems(state, actions)
    : loggedOutItems(state.isDemoMode, actions);
  if (state.canPost && actions.onCreateGroup)
    items.push(
      headerButton("New group", "button", actions.onCreateGroup, {
        dataset: { action: "new-group", ...REQUIRES_CONNECTION_DATASET },
      }),
    );
  items.push(
    headerButton("Create event", "button button--primary", actions.onCompose, {
      dataset: REQUIRES_CONNECTION_DATASET,
    }),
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
