/**
 * Why an app-password login failed, in words that say what to do (issue #3).
 *
 * The servers' own messages ("Invalid identifier or password", "Unexpected
 * fetchHandler() error: Failed to fetch") don't tell the user whether they mistyped
 * their handle, used the wrong password or are offline. Each step of the login runs
 * through explainLoginFailure, which turns a failure it recognises into a LoginError
 * with one of LOGIN_FAILURE_MESSAGES, keeping the original error as its `cause`. A
 * failure it does not recognise is rethrown unchanged.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/loginFailures
 */
import { XrpcError } from "../xrpc/xrpcRequests.js";
import { NO_PDS_IN_DID_DOCUMENT_MESSAGE } from "./accountServerDiscovery.js";

/** Bluesky's settings page where users create app passwords. */
export const APP_PASSWORDS_SETTINGS_URL =
  "https://bsky.app/settings/app-passwords";

/** What the login form says when a login fails, one message per cause. */
export const LOGIN_FAILURE_MESSAGES = Object.freeze({
  handleNotFound:
    "We couldn't find that Bluesky handle. Check the spelling, e.g. alice.bsky.social.",
  directoryUnreachable:
    "Couldn't reach Bluesky to look up that handle. Check your connection and try again.",
  noPds:
    "That account doesn't list a Bluesky server (PDS), so it can't log in here.",
  pdsUnreachable:
    "Couldn't reach your Bluesky server (PDS). Check your connection, or try again in a minute.",
  wrongPassword:
    "That app password didn't work. Check it, or create a new one in Bluesky's settings.",
  needsAppPassword:
    "This account asked for an email code, which means a main password was used. Log in with an app password instead.",
  rateLimited:
    "Bluesky is getting too many login attempts right now. Wait a minute and try again.",
});

/** From this HTTP status up, a refusal means "the server is down", not "you got it wrong". */
const SERVER_ERROR_STATUS = 500;

/** HTTP status of a refused login (wrong identifier or password). */
const UNAUTHORIZED_STATUS = 401;

/** HTTP status of "too many requests": wait and retry, nothing was typed wrong. */
const RATE_LIMITED_STATUS = 429;

/**
 * Names of the session library's errors for a PDS that could not be reached, or that
 * answered with something other than an XRPC reply (e.g. a gateway's HTML error page).
 */
const PDS_UNREACHABLE_ERROR_NAMES = new Set([
  "TypeError",
  "XrpcFetchError",
  "XrpcInvalidResponseError",
]);

/** Name of the session library's error when the account asks for an email code. */
const AUTH_FACTOR_ERROR_NAME = "LexAuthFactorError";

/** XRPC error name of the same request, as the PDS sends it. */
const AUTH_FACTOR_XRPC_ERROR = "AuthFactorTokenRequired";

/** A login that failed for a known reason. */
export class LoginError extends Error {
  /**
   * Create the error for one cause.
   * @param {keyof typeof LOGIN_FAILURE_MESSAGES} code - which cause
   * @param {unknown} cause - the original error (null when there is none)
   */
  constructor(code, cause) {
    super(LOGIN_FAILURE_MESSAGES[code], { cause });
    this.name = "LoginError";
    this.code = code;
  }
}

/**
 * Why finding the account's PDS failed: no such handle, the directory could not be
 * reached (fetch rejects with a TypeError, or the server answered 5xx), too many
 * requests (429), or the account's DID document names no PDS.
 * @param {unknown} error - what findAccountPds threw
 * @returns {keyof typeof LOGIN_FAILURE_MESSAGES|null} - the cause, or null when the
 *   failure is not one of these
 */
export function lookupFailureCode(error) {
  if (error instanceof XrpcError && error.status === RATE_LIMITED_STATUS)
    return "rateLimited";
  if (error instanceof XrpcError)
    return error.status >= SERVER_ERROR_STATUS
      ? "directoryUnreachable"
      : "handleNotFound";
  if (error instanceof TypeError) return "directoryUnreachable";
  if (error?.message === NO_PDS_IN_DID_DOCUMENT_MESSAGE) return "noPds";
  return null;
}

/**
 * Why opening the session (createSession) failed.
 * @param {unknown} error - what the session library threw, after asXrpcError
 * @returns {keyof typeof LOGIN_FAILURE_MESSAGES|null} - the cause, or null when the
 *   failure is not one of these
 */
export function sessionFailureCode(error) {
  if (error?.name === AUTH_FACTOR_ERROR_NAME) return "needsAppPassword";
  if (error?.error === AUTH_FACTOR_XRPC_ERROR) return "needsAppPassword";
  if (PDS_UNREACHABLE_ERROR_NAMES.has(error?.name)) return "pdsUnreachable";
  if (!(error instanceof XrpcError)) return null;
  if (error.status >= SERVER_ERROR_STATUS) return "pdsUnreachable";
  if (error.status === UNAUTHORIZED_STATUS) return "wrongPassword";
  if (error.status === RATE_LIMITED_STATUS) return "rateLimited";
  return null;
}

/**
 * Run one step of the login, turning a failure it recognises into a LoginError.
 * @template T
 * @param {() => Promise<T>} step - the step to run
 * @param {(error: unknown) => (keyof typeof LOGIN_FAILURE_MESSAGES|null)} codeFor -
 *   the cause of a failure, or null to rethrow it unchanged
 * @returns {Promise<T>} - what the step returned
 * @throws {LoginError|unknown} the explained failure, or the original one
 */
export async function explainLoginFailure(step, codeFor) {
  try {
    return await step();
  } catch (error) {
    const code = codeFor(error);
    throw code ? new LoginError(code, error) : error;
  }
}
