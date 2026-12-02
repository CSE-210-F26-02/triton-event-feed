/**
 * The product's one user-facing name. JavaScript imports it from here; the static files
 * that cannot import (index.html, public/manifest.webmanifest, auth/demo/login.html)
 * spell it out, and tests/productName.test.js fails if any of them drifts from it.
 *
 * The record types keep their `app.communitymap.*` names (NSIDs): they are published
 * protocol identifiers stored in users' accounts, so renaming them would orphan every
 * record already saved. See docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md.
 * @module productName
 */

/** The name shown to users: page title, header, system notifications, the OAuth consent page. */
export const PRODUCT_NAME = "Triton Event Feed";
