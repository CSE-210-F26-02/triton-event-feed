/**
 * Shows the user why the app could not start, in place of the event list.
 *
 * Two kinds of problem: an invalid configuration (frontend/.env), which lists every
 * mistake, and an unexpected error while starting, which asks for a reload. Either
 * way the page explains itself instead of staying blank.
 * @module startupProblems
 */
import { createElementTree } from "./dom.js";
import { PRODUCT_NAME } from "./productName.js";

/** Where startup problems replace the event list. */
export const EVENT_LIST_SELECTOR = "#list";

/** Shown in place of the event list when the app fails to start. */
export const STARTUP_FAILURE_MESSAGE =
  "Something went wrong while loading the app. Please reload the page.";

/** Heading and hint of the invalid-configuration notice. */
const CONFIG_PROBLEM_HEADING = "The app is not configured correctly:";
const CONFIG_PROBLEM_HINT = "See frontend/.env.example.";

/**
 * The notice listing every configuration problem.
 * @param {string[]} problems - one readable message per problem
 * @returns {HTMLElement} - the notice
 */
function configProblemNotice(problems) {
  return createElementTree(
    "div",
    { class: "notice notice--error", role: "alert" },
    createElementTree("p", null, CONFIG_PROBLEM_HEADING),
    createElementTree(
      "ul",
      null,
      problems.map((problem) => createElementTree("li", null, problem)),
    ),
    createElementTree("p", null, CONFIG_PROBLEM_HINT),
  );
}

/**
 * Read a config (from frontend/.env via import.meta.env). When it is invalid, show what
 * is wrong on the page instead of starting a half-working app.
 * @template T
 * @param {() => T} read - e.g. () => loadConfig(import.meta.env)
 * @param {Document} [pageDocument] - the document to show problems in
 * @returns {T|null} - the config, or null when it was invalid (and reported)
 */
export function configOrReport(read, pageDocument = globalThis.document) {
  try {
    return read();
  } catch (error) {
    console.error(error);
    const problems = error.problems ?? [String(error.message ?? error)];
    const list = pageDocument?.querySelector(EVENT_LIST_SELECTOR);
    list?.replaceChildren(configProblemNotice(problems));
    list?.setAttribute("aria-busy", "false");
    return null;
  }
}

/**
 * Last-resort handler for errors that escape `start()` (e.g. required DOM missing).
 * Logs the cause and tells the user the page needs a reload instead of failing silently.
 * @param {unknown} error - the rejection reason from `start()`
 * @param {Document|null} [pageDocument=document] - the document to show the message in
 * @returns {void}
 */
export function reportStartupFailure(
  error,
  pageDocument = globalThis.document,
) {
  console.error(`${PRODUCT_NAME} failed to start:`, error);
  const list = pageDocument?.querySelector?.(EVENT_LIST_SELECTOR);
  if (!list) return;
  const message = pageDocument.createElement("p");
  message.className = "notice notice--error";
  message.setAttribute("role", "alert");
  message.textContent = STARTUP_FAILURE_MESSAGE;
  list.replaceChildren(message);
}
