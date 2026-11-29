/**
 * DeferredLoginMethods: the app's LoginMethods, before and after the login code loads.
 *
 * The login methods bring the Bluesky login libraries (about 45 KB compressed; see
 * loginMethodsFactory.js). So that the page can show events without waiting for them,
 * the app holds this stand-in instead: it has the same members as LoginMethods, and
 * loads the real ones on first use (restoreAll at startup, or load()). Until they have
 * loaded, nobody is logged in: `active` is null and `all` is empty.
 * @module login/deferredLoginMethods
 */
import { createLazyLoader } from "../util.js";
import { LoginMethods } from "./loginMethods.js";

/** The app's login methods, loaded on first use (see the module comment). */
export class DeferredLoginMethods {
  /** @type {LoginMethods|null} */
  #loaded = null;

  /** @type {() => Promise<LoginMethods>} */
  #loadOnce;

  /**
   * @param {() => Promise<LoginMethods>} loadLoginMethods - imports the login code and
   *   builds the LoginMethods (called once; again only if a load failed)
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
      this.#loaded = loginMethods;
      return loginMethods;
    });
  }

  /**
   * Load the login methods (once; later calls share the same load).
   * @returns {Promise<LoginMethods>} - the real login methods
   */
  load() {
    return this.#loadOnce();
  }

  /** @returns {boolean} - true once the login methods have loaded */
  get isLoaded() {
    return this.#loaded !== null;
  }

  /** @returns {import('./loginMethod.js').LoginMethod[]} - every method (none before loading) */
  get all() {
    return this.#loaded?.all ?? [];
  }

  /** @returns {import('./loginMethod.js').LoginMethod|null} - the logged-in method, if any */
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
   * Load the login methods, then let each restore its session (see LoginMethods).
   * @returns {Promise<import('./loginMethods.js').RestoreSummary>} - what was restored
   * @throws {Error} when the login code could not be loaded (e.g. offline, not cached)
   */
  async restoreAll() {
    return (await this.load()).restoreAll();
  }

  /**
   * Log out of the active method, if any (nothing to do before loading).
   * @returns {Promise<void>} - resolves once logged out
   */
  async logout() {
    await this.#loaded?.logout();
  }
}
