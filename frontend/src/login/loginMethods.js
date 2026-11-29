/**
 * LoginMethods: the list of ways the user can log in, and which one is in use.
 *
 * The app creates one LoginMethods with every available LoginMethod, in the order their
 * tabs appear in the login dialog (the first is the default). Everything else asks it
 * "who is logged in?" (`active`) instead of checking each method, so adding a method
 * only means adding it to that list in login/loginMethodsFactory.js (createLoginMethods).
 * @module login/loginMethods
 */
import { LoginMethod } from "./loginMethod.js";

/**
 * What restoreAll() found at startup, across every method.
 * @typedef {object} RestoreSummary
 * @property {boolean} cancelled a login that left the page was cancelled by the user
 * @property {unknown[]} loginFailures errors of logins that left the page and failed
 *   (cancellations excluded): worth telling the user
 * @property {{methodId: string, error: unknown}[]} unavailable methods that could not
 *   start at all (e.g. OAuth while offline): worth logging; the others still work
 * @property {string|null} returnTo the route a login started from, if it left the page
 */

/** The login methods of the app (see the module comment). */
export class LoginMethods {
  /** @type {LoginMethod[]} */
  #methods;

  /**
   * @param {LoginMethod[]} methods every available method, default first
   * @throws {TypeError} when the list is empty, holds something that is not a
   *   LoginMethod, or two methods share an id
   */
  constructor(methods) {
    if (!Array.isArray(methods) || methods.length === 0)
      throw new TypeError("LoginMethods needs at least one LoginMethod");
    const ids = new Set();
    for (const method of methods) {
      if (!(method instanceof LoginMethod))
        throw new TypeError("Every login method must extend LoginMethod");
      if (ids.has(method.id))
        throw new TypeError(`Two login methods share the id "${method.id}"`);
      ids.add(method.id);
    }
    this.#methods = [...methods];
  }

  /** @returns {LoginMethod[]} every method, in tab order (default first) */
  get all() {
    return [...this.#methods];
  }

  /**
   * The method the user is logged in with, or null while logged out.
   * @returns {LoginMethod|null}
   */
  get active() {
    return this.#methods.find((method) => method.loggedIn) ?? null;
  }

  /**
   * Find a method by its id.
   * @param {string} id e.g. "oauth"
   * @returns {LoginMethod|null}
   */
  byId(id) {
    return this.#methods.find((method) => method.id === id) ?? null;
  }

  /**
   * At startup: let every method restore its session or finish a login that left the
   * page. A method that cannot start (e.g. offline) is reported, not fatal: the others
   * still work.
   * @returns {Promise<RestoreSummary>}
   */
  async restoreAll() {
    const summary = {
      cancelled: false,
      loginFailures: [],
      unavailable: [],
      returnTo: null,
    };
    for (const method of this.#methods) {
      let result;
      try {
        result = await method.restore();
      } catch (error) {
        summary.unavailable.push({ methodId: method.id, error });
        continue;
      }
      if (result.cancelled) summary.cancelled = true;
      else if (result.loginFailure)
        summary.loginFailures.push(result.loginFailure);
      summary.returnTo ??= result.returnTo ?? null;
    }
    return summary;
  }

  /**
   * Log out of the active method, if any.
   * @returns {Promise<void>}
   */
  async logout() {
    await this.active?.logout();
  }
}
