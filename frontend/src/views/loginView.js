/**
 * Login dialog: one tab per login method, built from each method's `form` description
 * (see LoginMethod in src/login/loginMethod.js).
 *
 * Today that is "Bluesky" (OAuth, the default: the user approves this app on their own
 * Bluesky sign-in page, so they never type a password into our site) and "App password".
 * The dialog does not know either method: it renders the fields a method asks for and
 * calls `method.login(values)`. A new login method therefore appears here as a new tab
 * without any change to this file. With a single method (e.g. the ?mock preview, whose
 * fake account server does not do OAuth) the form is shown without tabs.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module views/loginView
 */
import {
  closeDialog,
  createElementTree,
  openDialog,
  safeHttpUrl,
} from "../dom.js";

/** Title of the dialog. */
export const LOGIN_DIALOG_TITLE = "Log in with Bluesky";

/** Keys that move between tabs (WAI-ARIA tabs pattern). */
const PREVIOUS_TAB_KEYS = new Set(["ArrowLeft", "ArrowUp"]);
const NEXT_TAB_KEYS = new Set(["ArrowRight", "ArrowDown"]);

/**
 * @typedef {object} LoginRequest
 * @property {string} [reason] - why login is needed, shown above the form
 *   (e.g. "Log in to subscribe to this event.")
 * @property {() => (void|Promise<void>)} [onLoggedIn] - runs once after a successful
 *   login from this dialog, after the global onLoggedIn; never runs if the dialog is
 *   cancelled, or for a method that leaves the page (the page reloads instead)
 */

/**
 * The "why log in" line shown under the dialog title.
 * @param {unknown} reason - LoginRequest.reason
 * @returns {HTMLElement|null} - null when there is no reason to show (missing, not a
 *   string, or only whitespace)
 */
function renderLoginReason(reason) {
  if (typeof reason !== "string" || !reason.trim()) return null;
  return createElementTree(
    "p",
    { class: "hint", id: "login-reason" },
    reason.trim(),
  );
}

/**
 * The link after a field's hint, when the field has one and its address is http(s).
 * @param {import('../login/loginMethod.js').LoginField} field - the field to draw
 * @returns {(string|HTMLElement)[]|null} - a space and the link, or null when there is
 *   no link (or its address is not http(s))
 */
function renderHintLink(field) {
  const href = field.hintLink && safeHttpUrl(field.hintLink.href);
  if (!href) return null;
  return [
    " ",
    createElementTree(
      "a",
      { href, target: "_blank", rel: "noopener noreferrer" },
      field.hintLink.text,
    ),
  ];
}

/**
 * One labelled input of a login form.
 * @param {string} methodId - the login method's id (keeps element ids unique)
 * @param {import('../login/loginMethod.js').LoginField} field - the field to draw
 * @returns {HTMLElement} - the field: label, optional hint and input
 */
function renderField(methodId, field) {
  const id = `login-${methodId}-${field.name}`;
  const hintId = field.hint ? `${id}-hint` : null;
  return createElementTree(
    "div",
    { class: "field" },
    createElementTree("label", { for: id }, field.label),
    hintId &&
      createElementTree(
        "p",
        { class: "hint", id: hintId },
        field.hint,
        renderHintLink(field),
      ),
    createElementTree("input", {
      id,
      name: field.name,
      type: field.type ?? "text",
      required: true,
      autocapitalize: "none",
      ...(field.autocomplete ? { autocomplete: field.autocomplete } : {}),
      ...(field.placeholder ? { placeholder: field.placeholder } : {}),
      ...(hintId ? { "aria-describedby": hintId } : {}),
    }),
  );
}

/**
 * A login method's form: its notice (if any), its fields, a status line, and submit +
 * Cancel buttons.
 * @param {import('../login/loginMethod.js').LoginMethod} method - the login method
 * @param {() => void} onCancel - closes the dialog
 * @returns {{form: HTMLFormElement, status: HTMLElement, submit: HTMLButtonElement}} -
 *   the form, its status line and its submit button
 */
function renderMethodForm(method, onCancel) {
  const status = createElementTree("p", {
    class: "form-status",
    role: "status",
  });
  const submit = createElementTree(
    "button",
    { type: "submit", class: "button button--gold" },
    method.form.submitLabel,
  );
  const notice = method.form.notice
    ? createElementTree(
        "p",
        { class: "notice", role: "note", dataset: { loginNotice: "" } },
        method.form.notice,
      )
    : null;
  const form = createElementTree(
    "form",
    { class: "compose", dataset: { loginMethod: method.id } },
    notice,
    method.form.fields.map((field) => renderField(method.id, field)),
    status,
    createElementTree(
      "div",
      { class: "card__actions card__actions--fill" },
      submit,
      createElementTree(
        "button",
        { type: "button", class: "button", onclick: onCancel },
        "Cancel",
      ),
    ),
  );
  return { form, status, submit };
}

/**
 * The values typed into a login form, keyed by field name.
 * @param {HTMLFormElement} form - the login form
 * @param {import('../login/loginMethod.js').LoginField[]} fields - its fields
 * @returns {import('../login/loginMethod.js').Credentials} - the typed values
 */
const readCredentials = (form, fields) =>
  Object.fromEntries(
    fields.map((field) => [field.name, form.elements[field.name].value]),
  );

/**
 * One tab button of the login dialog.
 * @param {import('../login/loginMethod.js').LoginMethod} method - the tab's method
 * @returns {HTMLButtonElement} - the tab
 */
const renderTab = (method) =>
  createElementTree(
    "button",
    {
      type: "button",
      role: "tab",
      id: `login-tab-${method.id}`,
      "aria-controls": `login-panel-${method.id}`,
      dataset: { tab: method.id },
    },
    method.form.tabLabel,
  );

/**
 * The panel shown while a tab is selected.
 * @param {import('../login/loginMethod.js').LoginMethod} method - the tab's method
 * @param {HTMLFormElement} form - the method's form
 * @returns {HTMLElement} - the panel
 */
const renderTabPanel = (method, form) =>
  createElementTree(
    "div",
    {
      role: "tabpanel",
      id: `login-panel-${method.id}`,
      "aria-labelledby": `login-tab-${method.id}`,
    },
    form,
  );

/**
 * Which tab a key moves to (arrows wrap around; Home / End jump to the ends).
 * @param {string} key - KeyboardEvent.key
 * @param {number} current - index of the focused tab
 * @param {number} tabCount - number of tabs
 * @returns {number|null} - the new index, or null for keys that do not move
 */
export function nextTabIndex(key, current, tabCount) {
  if (PREVIOUS_TAB_KEYS.has(key)) return (current - 1 + tabCount) % tabCount;
  if (NEXT_TAB_KEYS.has(key)) return (current + 1) % tabCount;
  if (key === "Home") return 0;
  if (key === "End") return tabCount - 1;
  return null;
}

/**
 * Wrap the methods' forms in an accessible tab list (the first method selected).
 * @param {import('../login/loginMethod.js').LoginMethod[]} methods - the methods
 * @param {HTMLFormElement[]} forms - the form of each method, same order
 * @returns {HTMLElement} - the tabs and their panels
 */
function renderLoginTabs(methods, forms) {
  const tabs = methods.map(renderTab);
  const panels = methods.map((method, index) =>
    renderTabPanel(method, forms[index]),
  );
  /**
   * Show one tab's panel and hide the others.
   * @param {number} selectedIndex - the tab to show
   * @param {{focus?: boolean}} [options] - focus the tab (keyboard navigation)
   * @returns {void}
   */
  const select = (selectedIndex, { focus = false } = {}) => {
    for (const [index, tab] of tabs.entries()) {
      const isSelected = index === selectedIndex;
      tab.setAttribute("aria-selected", String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      panels[index].hidden = !isSelected;
    }
    if (focus) tabs[selectedIndex].focus();
  };
  const tabList = createElementTree(
    "div",
    { role: "tablist", class: "tabs", "aria-label": "How to log in" },
    tabs,
  );
  for (const [index, tab] of tabs.entries())
    tab.addEventListener("click", () => select(index));
  tabList.addEventListener("keydown", (keyEvent) => {
    const current = tabs.indexOf(document.activeElement);
    const next =
      current === -1 ? null : nextTabIndex(keyEvent.key, current, tabs.length);
    if (next === null) return;
    keyEvent.preventDefault();
    select(next, { focus: true });
  });
  select(0);
  return createElementTree("div", { class: "login-tabs" }, tabList, panels);
}

/**
 * @typedef {object} LoginDialog
 * @property {HTMLDialogElement} dialog - the dialog element
 * @property {import('../login/loginMethod.js').LoginMethod[]} methods - in tab order
 * @property {() => string} getReturnTo - the route to come back to after a login that
 *   leaves the page
 * @property {(() => (void|Promise<void>))|undefined} onLoggedIn - runs after every login
 * @property {() => void} close - closes the dialog
 */

/**
 * Show a login failure in the form's status line (announced at once) and allow retrying.
 * @param {import('../login/loginMethod.js').LoginMethod} method - the method that failed
 * @param {ReturnType<typeof renderMethodForm>} parts - its form's status and submit
 * @param {Error} error - why it failed
 * @returns {void}
 */
function showLoginFailure(method, { status, submit }, error) {
  status.setAttribute("role", "alert");
  status.textContent = `${method.form.failurePrefix}: ${error.message}`;
  submit.disabled = false;
}

/**
 * Log in with one method when its form is submitted. A method that leaves the page
 * keeps the dialog open (the browser is navigating away); any other closes it and
 * runs the callbacks.
 * @param {LoginDialog} loginDialog - the dialog and its callbacks
 * @param {import('../login/loginMethod.js').LoginMethod} method - the form's method
 * @param {ReturnType<typeof renderMethodForm>} parts - the method's form
 * @param {LoginRequest['onLoggedIn']} afterThisLogin - runs after this login only
 * @returns {void}
 */
function wireLoginForm(loginDialog, method, parts, afterThisLogin) {
  const { form, status, submit } = parts;
  form.addEventListener("submit", async (submitEvent) => {
    submitEvent.preventDefault();
    submit.disabled = true;
    status.setAttribute("role", "status");
    status.textContent = method.form.submittingMessage;
    try {
      const credentials = readCredentials(form, method.form.fields);
      await method.login(credentials, { returnTo: loginDialog.getReturnTo() });
    } catch (error) {
      showLoginFailure(method, parts, error);
      return;
    }
    if (method.form.leavesPage) return;
    submit.disabled = false;
    loginDialog.close();
    await loginDialog.onLoggedIn?.();
    await afterThisLogin?.();
  });
}

/**
 * Fill the dialog for one request and open it: the title, the reason (if any), and
 * one form per method (in tabs when there are several).
 * @param {LoginDialog} loginDialog - the dialog and its callbacks
 * @param {LoginRequest} [request] - why login is needed, and what to do after it
 * @returns {void}
 */
function openLoginDialog(
  loginDialog,
  { reason, onLoggedIn: afterThisLogin } = {},
) {
  const { dialog, methods } = loginDialog;
  const forms = methods.map((method) => {
    const parts = renderMethodForm(method, loginDialog.close);
    wireLoginForm(loginDialog, method, parts, afterThisLogin);
    return parts.form;
  });
  const body =
    methods.length === 1 ? forms[0] : renderLoginTabs(methods, forms);
  // Native replaceChildren() turns non-node values into text, so a missing reason
  // must be left out entirely (passing `undefined` would show the word "undefined").
  const reasonNotice = renderLoginReason(reason);
  dialog.replaceChildren(
    createElementTree("h2", { id: "login-title" }, LOGIN_DIALOG_TITLE),
    ...(reasonNotice ? [reasonNotice] : []),
    body,
  );
  openDialog(dialog);
}

/**
 * Create the login dialog controller.
 * @param {{methods: import('../login/loginMethod.js').LoginMethod[],
 *   getReturnTo?: () => string, onLoggedIn?: () => (void|Promise<void>)}} dependencies
 *   - `methods` in tab order (the first is the default); `getReturnTo` gives the route
 *   to come back to after a login that leaves the page (default: the current hash)
 * @returns {{open(request?: LoginRequest): void, element: HTMLDialogElement}} - open
 *   shows the dialog; element is the dialog itself
 * @throws {TypeError} when there is no login method
 */
export function createLoginView({
  methods,
  getReturnTo = () => globalThis.location?.hash ?? "",
  onLoggedIn,
}) {
  if (!Array.isArray(methods) || methods.length === 0)
    throw new TypeError("createLoginView needs at least one login method");
  const dialog = createElementTree("dialog", {
    class: "dialog",
    "aria-labelledby": "login-title",
  });
  /** @type {LoginDialog} */
  const loginDialog = {
    dialog,
    methods,
    getReturnTo,
    onLoggedIn,
    close: () => closeDialog(dialog),
  };
  return {
    open: (request) => openLoginDialog(loginDialog, request),
    element: dialog,
  };
}
