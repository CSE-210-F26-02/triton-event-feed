/**
 * The page's entry point (index.html loads this file): starts the app when the page has
 * its event list. Kept apart from app.js so that importing app.js (as the tests do) never
 * starts anything; app.js only exports.
 * @module main
 */
import { APP_ROOT_SELECTOR, start } from "./app.js";
import { reportStartupFailure } from "./startupProblems.js";

if (document.querySelector(APP_ROOT_SELECTOR)) {
  start().catch((error) => reportStartupFailure(error));
}
