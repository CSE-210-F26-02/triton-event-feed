/**
 * LoginMethod: the interface every way of logging in implements (the "AuthProvider"
 * interface issue #3 asks for, so OAuth (#4) and app passwords are interchangeable).
 *
 * The app supports several login methods (today: Bluesky OAuth and app password). Each is
 * a subclass of LoginMethod, so the rest of the app (the login dialog, the account
 * header, subscriptions, the compose form) only talks to this interface and never needs
 * to know which method the user picked. To add a method:
 *   1. write a class that `extends LoginMethod` and implements the members marked
 *      "abstract" below (see AppPasswordLogin and OAuthLogin for examples);
 *   2. add an instance to the LoginMethods list in login/loginMethodsFactory.js.
 * The login dialog builds a tab for it from its `form` description automatically.
 *
 * What a subclass provides (abstract):
 *   - identity: `id`, `form` (what its login form asks for);
 *   - session state: `loggedIn`, `did`, `handle`;
 *   - lifecycle: `login(credentials)`, `logout()`, optionally `restore()`;
 *   - transport: `postXrpc()` / `getXrpc()`, how to send a request to the user's PDS;
 *     `getAuthenticatedXrpc()` (has a default) for the few reads that must prove who
 *     is asking, e.g. com.atproto.server.getServiceAuth (see serviceAuth.js).
 * A login method knows nothing about this app's records: recordWriterFor(method) in
 * records/accountWriter.js builds the record operations (createEvent, createSubscription, ...)
 * on top of its transport, the same way for every method.
 *
 * Background (full glossary: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md):
 * logging in gives the app a session on the user's own account server (their PDS), and
 * every read or write is an XRPC request to it, `<PDS>/xrpc/<method name>`.
 * @module login/loginMethod
 */
/**
 * One input of a login form.
 * @typedef {object} LoginField
 * @property {string} name key of this value in the credentials passed to login()
 * @property {string} label visible label
 * @property {"text"|"password"} [type] input type (default "text")
 * @property {string} [autocomplete] browser autofill hint, e.g. "username"
 * @property {string} [placeholder] example value
 * @property {string} [hint] help text shown under the label
 * @property {{href: string, text: string}} [hintLink] a link shown after the hint
 *   (opens in a new tab), e.g. where to create an app password
 */

/**
 * What a method's tab in the login dialog shows and says.
 * @typedef {object} LoginForm
 * @property {string} tabLabel name of the tab, e.g. "Bluesky"
 * @property {string} [notice] a note shown above the fields, e.g. that the method is a
 *   temporary developer login
 * @property {LoginField[]} fields the inputs, in order
 * @property {string} submitLabel text of the submit button
 * @property {string} submittingMessage status shown while login() runs
 * @property {string} failurePrefix start of the message shown when login() fails
 * @property {boolean} leavesPage true when a successful login navigates away (e.g. to
 *   an OAuth sign-in page) instead of resolving, so the dialog must not close itself
 */

/**
 * Values the user typed, keyed by LoginField.name (e.g. {handle, password}).
 * @typedef {Record<string, string>} Credentials
 */

/**
 * What a method found when the app started.
 * @typedef {object} RestoreResult
 * @property {boolean} loggedIn true when a session is active
 * @property {boolean} cancelled true when the user cancelled a login that left the page
 *   (e.g. denied consent on the OAuth sign-in page)
 * @property {unknown} loginFailure the error of a failed login that left the page, or null
 * @property {string|null} returnTo the route the login started from, if it left the page
 */

/**
 * Optional callbacks every login method accepts.
 * @typedef {object} LoginMethodHooks
 * @property {() => void} [onSessionExpired] told when the session ended by itself (it
 *   could not be refreshed any more), not by logout()
 */

/** Error name (error.error) the forms turn into "Your session expired. Log in again". */
export const SESSION_EXPIRED_ERROR = "ExpiredToken";

/**
 * The error a login method throws once its session has ended by itself, the same for
 * every method so the forms report it the same way.
 * @param {string} message - what to tell the user, e.g. "Your Bluesky session has expired"
 * @returns {Error & {error: string}} - an Error whose `error` is SESSION_EXPIRED_ERROR
 */
export const sessionExpiredError = (message) =>
  Object.assign(new Error(message), { error: SESSION_EXPIRED_ERROR });

/** A RestoreResult for "nothing happened while the app was closed". */
export const NOTHING_TO_RESTORE = Object.freeze({
  cancelled: false,
  loginFailure: null,
  returnTo: null,
});

/**
 * The error an abstract member throws when a subclass forgot to implement it.
 * @param {object} instance - the login method
 * @param {string} memberName - the missing member, e.g. "login"
 * @returns {Error} - an Error naming the subclass and the missing member
 */
const notImplemented = (instance, memberName) =>
  new Error(`${instance.constructor.name} must implement ${memberName}`);

/** Abstract base class of every login method (see the module comment). */
export class LoginMethod {
  /**
   * Keep the hooks every login method shares.
   * @param {LoginMethodHooks} [hooks] - what to call when the session ends by itself
   * @throws {TypeError} when called on LoginMethod itself (it is abstract), or when
   *   onSessionExpired is not a function
   */
  constructor({ onSessionExpired = () => {} } = {}) {
    if (new.target === LoginMethod)
      throw new TypeError("LoginMethod is abstract: use a subclass");
    if (typeof onSessionExpired !== "function")
      throw new TypeError("onSessionExpired must be a function");
    this.onSessionExpired = onSessionExpired;
  }

  // ---- identity (abstract) ----------------------------------------------------------

  /**
   * Stable id, e.g. "oauth"; also used in element ids of the login dialog.
   * @returns {string} - the method's id
   */
  get id() {
    throw notImplemented(this, "id");
  }

  /**
   * What this method's login form asks for and says.
   * @returns {LoginForm} - the form description
   */
  get form() {
    throw notImplemented(this, "form");
  }

  // ---- session state (abstract) -----------------------------------------------------

  /**
   * Whether this method has an active session.
   * @returns {boolean} - true while logged in
   */
  get loggedIn() {
    throw notImplemented(this, "loggedIn");
  }

  /**
   * The logged-in account's permanent id (DID).
   * @returns {string|null} - the DID, or null while logged out
   */
  get did() {
    throw notImplemented(this, "did");
  }

  /**
   * The logged-in account's username (handle).
   * @returns {string|null} - the handle, or null while logged out or unknown
   */
  get handle() {
    throw notImplemented(this, "handle");
  }

  // ---- lifecycle ----------------------------------------------------------------------

  /**
   * At startup: pick up a saved session, or finish a login that left the page. The
   * default reports the current state; methods with redirects override it.
   * @returns {Promise<RestoreResult>} - what was found
   */
  async restore() {
    return { ...NOTHING_TO_RESTORE, loggedIn: this.loggedIn };
  }

  /**
   * Log in with what the user typed into this method's form (abstract).
   * @param {Credentials} _credentials - values keyed by LoginField.name
   * @param {{returnTo?: string}} [_options] - the route to come back to, for methods
   *   that leave the page
   * @returns {Promise<{did: string|null, handle: string|null}>} - the account; nulls for
   *   methods whose form `leavesPage` (the browser navigates away, and the account is
   *   known after restore() on the way back)
   * @throws {Error} with a readable message when the login is refused
   */
  async login(_credentials, _options) {
    throw notImplemented(this, "login");
  }

  /**
   * End the session here and, best effort, on the server (abstract).
   * @returns {Promise<void>} - resolves once the session is forgotten here
   */
  async logout() {
    throw notImplemented(this, "logout");
  }

  // ---- transport (abstract, used by records/accountWriter.recordWriterFor) ----------------

  /**
   * Send a logged-in write to the user's PDS (abstract).
   * @param {string} _xrpcMethod - e.g. "com.atproto.repo.createRecord"
   * @param {object} _body - the JSON body
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
   */
  async postXrpc(_xrpcMethod, _body) {
    throw notImplemented(this, "postXrpc");
  }

  /**
   * Send a read to the user's PDS (abstract).
   * @param {string} _xrpcMethod - e.g. "com.atproto.repo.listRecords"
   * @param {URLSearchParams} _params - the query parameters
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
   */
  async getXrpc(_xrpcMethod, _params) {
    throw notImplemented(this, "getXrpc");
  }

  /**
   * Send a read that must carry the logged-in session's credentials, because the PDS
   * answers it only for the account itself (e.g. com.atproto.server.getServiceAuth).
   * The default sends it through getXrpc, which is right for methods whose reads
   * already go through the session (OAuthLogin). A method that sends its reads
   * without credentials (AppPasswordLogin: records are public) must override it.
   * @param {string} xrpcMethod - e.g. "com.atproto.server.getServiceAuth"
   * @param {URLSearchParams} params - the query parameters
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
   */
  async getAuthenticatedXrpc(xrpcMethod, params) {
    return this.getXrpc(xrpcMethod, params);
  }
}
