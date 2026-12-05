/**
 * DeferredLoginMethods: the app's LoginMethods, before and after the login code loads.
 *
 * The login methods bring the Bluesky login libraries (about 45 KB compressed; see
 * loginMethodsFactory.js). So that the page can show events without waiting for them,
 * the app holds this stand-in instead: it has the same members as LoginMethods, and
 * loads the real ones on first use: restoreAll() at startup when a saved login may
 * exist (login/savedLoginHints.js), or load() when someone opens the login dialog.
 * Loading always runs each method's restore once, since a method must start (e.g.
 * create its OAuth client) before it can log in. Until then, nobody is logged in:
 * `active` is null and `all` is empty.
 * @module login/deferredLoginMethods
 */
import { createLazyLoader } from "../util.js";
import { LoginMethods } from "./loginMethods.js";

/** The app's login methods, loaded on first use (see the module comment). */
export class DeferredLoginMethods {
  /** @type {LoginMethods|null} */
  #loaded = null;

  /** @type {import('./loginMethods.js').RestoreSummary|null} */
  #restoreSummary = null;

  /** @type {() => Promise<LoginMethods>} */
  #loadOnce;

  /**
   * Prepare to load the login methods on first use.
   * @param {() => Promise<LoginMethods>} loadLoginMethods - imports the login code and
   *   builds the LoginMethods (called once; again only if loading or restoring failed)
   * @throws {TypeError} when loadLoginMethods is not a function
   */
  constructor(loadLoginMethods) {
    if (typeof loadLoginMethods !== "function")
      throw new TypeError(
        "DeferredLoginMethods needs a loadLoginMethods function",
      );
    this.#loadOnce = createLazyLoader(async () => {
      const loginMethods = await loadLoginMethods();
      if (!(loginMethods instanceof LoginMethods))
        throw new TypeError("loadLoginMethods must resolve to a LoginMethods");
      this.#restoreSummary = await loginMethods.restoreAll();
      this.#loaded = loginMethods;
      return loginMethods;
    });
  }

  /**
   * Load the login methods and restore their sessions (once; later calls share it).
   * @returns {Promise<LoginMethods>} - the real login methods, ready to log in
   */
  load() {
    return this.#loadOnce();
  }

  /**
   * Whether the login methods have loaded and restored their sessions.
   * @returns {boolean} - true once the login methods have loaded and restored
   */
  get isLoaded() {
    return this.#loaded !== null;
  }

  /**
   * Every login method, in tab order.
   * @returns {import('./loginMethod.js').LoginMethod[]} - every method (none before
   *   loading)
   */
  get all() {
    return this.#loaded?.all ?? [];
  }

  /**
   * The method the user is logged in with.
   * @returns {import('./loginMethod.js').LoginMethod|null} - the logged-in method, if
   *   any (none before loading)
   */
  get active() {
    return this.#loaded?.active ?? null;
  }

  /**
   * Find a method by its id.
   * @param {string} id - e.g. "oauth"
   * @returns {import('./loginMethod.js').LoginMethod|null} - the method (null before loading)
   */
  byId(id) {
    return this.#loaded?.byId(id) ?? null;
  }

  /**
   * Load the login methods and let each restore its session (see LoginMethods); the
   * restore runs once, so later calls get the same summary.
   * @returns {Promise<import('./loginMethods.js').RestoreSummary>} - what was restored
   * @throws {Error} when the login code could not be loaded (e.g. offline, not cached)
   */
  async restoreAll() {
    await this.load();
    return this.#restoreSummary;
  }

  /**
   * Log out of the active method, if any (nothing to do before loading).
   * @returns {Promise<void>} - resolves once logged out
   */
  async logout() {
    await this.#loaded?.logout();
  }
}
