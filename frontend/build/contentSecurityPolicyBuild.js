/**
 * Build-time Content-Security-Policy (CSP) for the app's page.
 *
 * A CSP tells the browser which scripts, styles, images and connections the page may
 * use; anything else is refused. It is the main defence against scripts that should
 * not run on the page (e.g. injected through a bug), which could otherwise read what
 * the page can read. The policy depends on the build: the hash of the stylesheet that
 * inlineStylesheetBuild.js copies into index.html, and the Leaflet and map tile URLs
 * from frontend/.env. So this Vite plugin writes it into the built index.html as
 * <meta http-equiv="Content-Security-Policy">, right after <meta charset>, before
 * anything it governs. The backend adds what a <meta> policy cannot carry, such as
 * frame-ancestors (backend/utils/security_headers.py).
 *
 * What is allowed, and why:
 *   - scripts and stylesheets: this site, and only the exact Leaflet files (which the
 *     page also checks with their integrity hashes, see src/subresourceIntegrity.js);
 *   - the inline stylesheet: only by its hash, so no other inline style can apply;
 *   - images: this site, Leaflet's image folder, the map tile server, data: images
 *     (Leaflet cancels a tile's download by pointing it at a tiny built-in data: GIF),
 *     and any https address, because the logged-in user's avatar is served by their
 *     own account server (PDS), which can be anywhere (an image cannot run code);
 *   - connections: this site, plus any https address, because logging in with
 *     Bluesky talks to the user's own account server (PDS), which can be anywhere;
 *   - nothing else: no plugins (<object>), no <base> changes, forms only to this site.
 * @module contentSecurityPolicyBuild
 */
import { createHash } from "node:crypto";
import { ENV_KEYS } from "../src/config.js";

/** The .env keys the policy is built from: taken from src/config.js, never retyped. */
export const CSP_ENV_KEYS = Object.freeze({
  leafletScript: ENV_KEYS.leafletJsUrl,
  leafletStylesheet: ENV_KEYS.leafletCssUrl,
  tileUrl: ENV_KEYS.mapTileUrl,
  apiBaseUrl: ENV_KEYS.apiBaseUrl,
});

/** CSP keywords. */
const SELF = "'self'";
const NONE = "'none'";
/**
 * Any https address (the user's account server and its avatar files, OAuth servers,
 * handle resolvers).
 */
const ANY_HTTPS = "https:";
/** Inline data: images (Leaflet's empty tile, L.Util.emptyImageUrl). */
const DATA_IMAGES = "data:";

/** URL schemes a policy source may name. */
const ALLOWED_PROTOCOLS = Object.freeze(["http:", "https:"]);

/** Leaflet's stylesheet loads its images from this folder next to it. */
const LEAFLET_IMAGES_FOLDER = "images/";

/**
 * Marks a placeholder in a tile URL template, e.g. {s} or {z}. Its inside excludes "{"
 * as well as "}", so a failed match stops at the next "{" instead of rescanning the
 * rest of the text from every "{" (linear, not quadratic, time).
 */
const TEMPLATE_PLACEHOLDER = /\{[^{}]*\}/;

/** The hash algorithm CSP uses for inline styles here. */
const INLINE_HASH_ALGORITHM = "sha256";

/** Every inline <style> element of a page, capturing its text. */
const INLINE_STYLE = /<style>([\s\S]*?)<\/style>/g;

/** Where the policy goes: right after the charset declaration, else at <head>'s start. */
const CHARSET_META = /<meta charset="[^"]*"\s*\/?>/i;
const HEAD_START = /<head[^>]*>/i;

/**
 * Parse an absolute http(s) URL.
 * @param {unknown} value - a value from the environment
 * @returns {URL|null} - the URL, or null when it is not an absolute http(s) URL
 */
function parseHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return ALLOWED_PROTOCOLS.includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/**
 * The CSP source for one exact file: its URL without query or fragment.
 * @param {unknown} value - the file's URL
 * @returns {string|null} - e.g. "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"
 */
export function exactFileSource(value) {
  const url = parseHttpUrl(value);
  return url ? `${url.origin}${url.pathname}` : null;
}

/**
 * The folder Leaflet's stylesheet loads its images from (images/ next to it).
 * @param {unknown} stylesheetUrl - the Leaflet stylesheet's URL
 * @returns {string|null} - e.g. "https://unpkg.com/leaflet@1.9.4/dist/images/"
 */
export function leafletImagesSource(stylesheetUrl) {
  const url = parseHttpUrl(stylesheetUrl);
  return url ? new URL(LEAFLET_IMAGES_FOLDER, url).href : null;
}

/**
 * The CSP source for the map tile server. A placeholder in the leftmost part of the
 * host (e.g. {s}.tile.example.org, several servers) becomes a wildcard.
 * @param {unknown} tileUrlTemplate - e.g. "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
 * @returns {string|null} - e.g. "https://tile.openstreetmap.org", or null when unusable
 */
export function tileServerSource(tileUrlTemplate) {
  if (typeof tileUrlTemplate !== "string") return null;
  const match = /^(https?):\/\/([^/]+)/.exec(tileUrlTemplate.trim());
  if (!match) return null;
  const [, scheme, host] = match;
  const [firstLabel, ...restLabels] = host.split(".");
  const sharedHost = restLabels.join(".");
  // Only the leftmost part of the host may be a placeholder (it becomes "*").
  if (TEMPLATE_PLACEHOLDER.test(sharedHost)) return null;
  if (!TEMPLATE_PLACEHOLDER.test(firstLabel))
    return parseHttpUrl(`${scheme}://${host}`)?.origin ?? null;
  const usable = sharedHost && parseHttpUrl(`${scheme}://${sharedHost}`);
  return usable ? `${scheme}://*.${sharedHost}` : null;
}

/**
 * The origin of the API, when it is on another site (VITE_API_BASE_URL is a full URL);
 * null when it is this site (empty or a path such as "/backend").
 * @param {unknown} apiBaseUrl - VITE_API_BASE_URL
 * @returns {string|null} - e.g. "http://127.0.0.1:8000"
 */
export function apiOriginSource(apiBaseUrl) {
  return parseHttpUrl(apiBaseUrl)?.origin ?? null;
}

/**
 * The CSP hash source of every inline <style> in a page.
 * @param {string} html - the built index.html
 * @returns {string[]} - e.g. ["'sha256-abc...='"]
 */
export function inlineStyleHashSources(html) {
  return [...String(html).matchAll(INLINE_STYLE)].map(([, css]) => {
    const digest = createHash(INLINE_HASH_ALGORITHM)
      .update(css, "utf8")
      .digest("base64");
    return `'${INLINE_HASH_ALGORITHM}-${digest}'`;
  });
}

/**
 * Join directives into a policy, leaving out sources that could not be worked out.
 * @param {Array<[string, Array<string|null>]>} directives - name and sources
 * @returns {string} - e.g. "default-src 'self'; img-src 'self' https://tiles.test"
 */
function serializePolicy(directives) {
  return directives
    .map(([name, sources]) =>
      [name, ...new Set(sources.filter(Boolean))].join(" "),
    )
    .join("; ");
}

/**
 * Build the page's Content-Security-Policy (see the module comment for each rule).
 * @param {{env: Record<string, unknown>, inlineStyleHashes: string[]}} inputs - the
 *   build's environment, and the hashes of the page's inline styles
 * @returns {string} - the policy
 */
export function buildContentSecurityPolicy({ env, inlineStyleHashes }) {
  const leafletScript = exactFileSource(env?.[CSP_ENV_KEYS.leafletScript]);
  const leafletStylesheetUrl = env?.[CSP_ENV_KEYS.leafletStylesheet];
  return serializePolicy([
    ["default-src", [SELF]],
    ["script-src", [SELF, leafletScript]],
    [
      "style-src",
      [
        SELF,
        exactFileSource(leafletStylesheetUrl),
        ...(inlineStyleHashes ?? []),
      ],
    ],
    [
      "img-src",
      [
        SELF,
        DATA_IMAGES,
        ANY_HTTPS,
        leafletImagesSource(leafletStylesheetUrl),
        tileServerSource(env?.[CSP_ENV_KEYS.tileUrl]),
      ],
    ],
    [
      "connect-src",
      [SELF, ANY_HTTPS, apiOriginSource(env?.[CSP_ENV_KEYS.apiBaseUrl])],
    ],
    ["worker-src", [SELF]],
    ["manifest-src", [SELF]],
    ["object-src", [NONE]],
    ["base-uri", [SELF]],
    ["form-action", [SELF]],
  ]);
}

/**
 * Escape a value for an HTML attribute in double quotes.
 * @param {string} value - the attribute value
 * @returns {string} - the escaped value
 */
const escapeAttribute = (value) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/**
 * Put the policy into a page, as early as possible in <head>.
 * @param {string} html - the built index.html
 * @param {string} policy - from buildContentSecurityPolicy
 * @returns {string} - the page with the policy's <meta> tag
 * @throws {Error} when the page has no <head> (nothing would be protected)
 */
export function insertPolicyMeta(html, policy) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy)}" />`;
  const anchor = CHARSET_META.exec(html) ?? HEAD_START.exec(html);
  if (!anchor)
    throw new Error("index.html has no <head>: cannot add the security policy");
  const insertAt = anchor.index + anchor[0].length;
  return `${html.slice(0, insertAt)}\n    ${meta}${html.slice(insertAt)}`;
}

/**
 * Vite plugin that writes the Content-Security-Policy into the built index.html. It
 * must run after inlineStylesheetPlugin, whose inline style it hashes (list it after
 * that plugin in vite.config.mjs). Only runs for `vite build`: the dev server needs
 * inline scripts for hot reloading, which the policy would refuse.
 * @returns {import("vite").Plugin} - the plugin
 */
export function contentSecurityPolicyPlugin() {
  let env = {};
  return {
    name: "triton-content-security-policy",
    apply: "build",
    configResolved(config) {
      env = config.env ?? {};
    },
    transformIndexHtml: {
      order: "post",
      handler(html) {
        const policy = buildContentSecurityPolicy({
          env,
          inlineStyleHashes: inlineStyleHashSources(html),
        });
        return insertPolicyMeta(html, policy);
      },
    },
  };
}
