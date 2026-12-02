/**
 * Where the stories open the app: the seeded backend that serve.sh starts.
 *
 * The port is 8100 unless E2E_PORT is set. Setting it lets several copies of the repo
 * (e.g. git worktrees) run their stories at the same time without one run reaching
 * another run's server.
 *
 * The app is opened at 127.0.0.1, not localhost: Bluesky login (OAuth) only redirects a
 * local site back to the IP address.
 * @module appOrigin
 */

/** Port used when E2E_PORT is not set. */
const DEFAULT_E2E_PORT = 8100;

/** Lowest and highest valid TCP port numbers. */
const MIN_PORT = 1;
const MAX_PORT = 65535;

/**
 * Read the port from E2E_PORT, or use the default.
 * @param {string|undefined} configuredPort - the E2E_PORT environment variable
 * @returns {number} - the port the backend listens on
 * @throws {Error} when E2E_PORT is set but is not a whole number from 1 to 65535
 */
export function e2ePortFrom(configuredPort) {
  if (configuredPort === undefined || configuredPort.trim() === "")
    return DEFAULT_E2E_PORT;
  const port = Number(configuredPort);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT)
    throw new Error(
      `E2E_PORT must be a port number from ${MIN_PORT} to ${MAX_PORT}, got "${configuredPort}"`,
    );
  return port;
}

/** The port the seeded backend listens on during the stories. */
export const E2E_PORT = e2ePortFrom(process.env.E2E_PORT);

/** The app's address in every story. */
export const APP_ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
