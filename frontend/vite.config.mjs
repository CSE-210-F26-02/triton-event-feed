import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { contentSecurityPolicyPlugin } from "./build/contentSecurityPolicyBuild.js";
import { inlineStylesheetPlugin } from "./build/inlineStylesheetBuild.js";
import { mapResourceHintsPlugin } from "./build/mapResourceHintsBuild.js";
import {
  SERVICE_WORKER_FILE_NAME,
  serviceWorkerDevServerPlugin,
  serviceWorkerPlugin,
} from "./build/serviceWorkerBuild.js";

/** The hand-written service worker (frontend/sw.js) the two plugins below fill in. */
const SERVICE_WORKER_SOURCE_PATH = fileURLToPath(
  new URL(`./${SERVICE_WORKER_FILE_NAME}`, import.meta.url),
);

/** Folder `vite build` writes the site to; the FastAPI backend serves it. */
const BUILD_OUTPUT_DIR = "dist";

/**
 * Never inline small files as base64 (Vite's default inlines anything under 4 KB).
 * Inlined into index.html, which is revalidated on every visit, a file would be
 * downloaded again after each deploy; as its own hashed file in assets/ the backend
 * lets browsers keep it for a year (backend/utils/static_files.py).
 */
const ASSET_INLINE_LIMIT_BYTES = 0;

export default defineConfig({
  server: {
    fs: {
      // Let the dev server serve files from the repo root, so the frontend can
      // import the shared lexicon in ../lexicons (see src/lexicon/validateEvent.js).
      allow: [".."],
    },
  },
  build: {
    outDir: BUILD_OUTPUT_DIR,
    emptyOutDir: true,
    assetsInlineLimit: ASSET_INLINE_LIMIT_BYTES,
  },
  plugins: [
    // Copies the app's small stylesheet into dist/index.html, so the first paint does
    // not wait for a second file.
    inlineStylesheetPlugin(),
    // Writes the Content-Security-Policy into dist/index.html. After the plugin above:
    // the policy allows the inlined stylesheet by its hash.
    contentSecurityPolicyPlugin(),
    // Adds Leaflet preloads and a tile server preconnect (URLs from .env) to
    // dist/index.html.
    mapResourceHintsPlugin(),
    // Emits dist/sw.js with a precache list of the hashed build files.
    serviceWorkerPlugin({ sourcePath: SERVICE_WORKER_SOURCE_PATH }),
    // Serves sw.js on the dev server with a precache list of the source files.
    serviceWorkerDevServerPlugin({ sourcePath: SERVICE_WORKER_SOURCE_PATH }),
  ],
});
