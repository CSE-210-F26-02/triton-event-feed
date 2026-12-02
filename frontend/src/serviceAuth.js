/**
 * Proof of who is asking: an AT Protocol "service auth" token.
 *
 * Our backend only gives an account's notifications to that account. To prove "I am
 * this DID", the app asks the user's own account server (their PDS) for a short-lived
 * token signed with the account's key (com.atproto.server.getServiceAuth), addressed to
 * our backend and bound to one method. The PDS issues it only to the account itself,
 * so the request goes through the login method's authenticated read,
 * `getAuthenticatedXrpc` (OAuth: allowed by the `rpc:` scope in
 * shared/oauth-client-metadata.json; app password: sent with the session's access
 * token, unlike that method's other reads, which are public and sent without one).
 * Each token is used once, so one is fetched per request. Spec: https://atproto.com/specs/xrpc ("Inter-Service Authentication").
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module serviceAuth
 */

/** The XRPC method that issues a service auth token. */
export const GET_SERVICE_AUTH_METHOD = "com.atproto.server.getServiceAuth";

/**
 * @typedef {object} ServiceAuthTarget
 * @property {string} audience - who the token is for: our backend's DID and service,
 *   e.g. "did:web:events.ucsd.edu#triton_notifications" (from GET /api/config)
 * @property {string} method - what the token may be used for, e.g.
 *   "app.communitymap.getNotifications" (from GET /api/config)
 */

/**
 * Ask the account's PDS for a service auth token.
 * @param {{did: string|null, getAuthenticatedXrpc(xrpcMethod: string,
 *   params: URLSearchParams): Promise<object>}|null} account - the logged-in login
 *   method (a LoginMethod), or null
 * @param {ServiceAuthTarget|null} target - the token's audience and method
 * @returns {Promise<string|null>} - the token, or null when nobody is logged in or the
 *   backend did not say where tokens go (e.g. offline before /api/config loaded)
 * @throws {Error} when the PDS refuses or answers without a token
 */
export async function requestServiceAuthToken(account, target) {
  if (!account?.did || typeof account.getAuthenticatedXrpc !== "function")
    return null;
  if (!target?.audience || !target?.method) return null;
  const params = new URLSearchParams({
    aud: target.audience,
    lxm: target.method,
  });
  const reply = await account.getAuthenticatedXrpc(
    GET_SERVICE_AUTH_METHOD,
    params,
  );
  if (typeof reply?.token !== "string" || !reply.token)
    throw new Error("The account server did not return a service auth token");
  return reply.token;
}

/**
 * Where tokens for notifications go, from the backend's GET /api/config.
 * @param {object|null} serverConfig - the backend's config, or null if not loaded
 * @returns {ServiceAuthTarget|null} - the target, or null when it is unknown
 */
export function notificationsTarget(serverConfig) {
  const audience = serverConfig?.notificationsAudience;
  const method = serverConfig?.notificationsMethod;
  return typeof audience === "string" && typeof method === "string"
    ? { audience, method }
    : null;
}
