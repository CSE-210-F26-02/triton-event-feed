/**
 * Build-time and dev-server support for the service worker (sw.js).
 *
 * `vite build` renames every bundled file with a content hash
 * (e.g. assets/index-BGWvOKFA.js), so sw.js cannot name them itself. sw.js is a
 * classic script that Vite does not bundle, so it cannot import shared constants
 * either. Both are written into it here, by replacing its `const NAME = ...;` lines:
 *   - SHELL: the files to precache, so the app still opens offline;
 *   - VERSION: a hash of the build, so each deploy gets fresh caches and the
 *     old ones (an old frontend) are deleted when the new worker activates;
 *   - STALE_RESPONSE_HEADER_NAME / _VALUE: the header that marks a cached API answer,
 *     from src/serviceWorkerContract.js (which api.js reads too);
 *   - MAP_TILE_URL_PATTERN / MAP_LIBRARY_URLS: which map tiles and Leaflet files it may
 *     keep for offline use, from frontend/.env (build/serviceWorkerMapSettings.js).
 * serviceWorkerPlugin emits dist/sw.js for a build. serviceWorkerDevServerPlugin serves
 * /sw.js on the dev server with VERSION "dev" and a SHELL of the source files read from
 * disk, so moving a source file never needs an edit to sw.js.
 * @module serviceWorkerBuild
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  STALE_RESPONSE_HEADER_NAME,
  STALE_RESPONSE_HEADER_VALUE,
} from "../src/serviceWorkerContract.js";
import {
  NO_MAP_CACHING,
  mapCachingSettings,
} from "./serviceWorkerMapSettings.js";

/** Name of the service worker, in the source folder and in dist/. */
export const SERVICE_WORKER_FILE_NAME = "sw.js";

/** A constant name sw.js may have replaced, e.g. "VERSION" (upper case and "_" only). */
const INJECTABLE_CONSTANT_NAME = /^[A-Z][A-Z_]*$/;

/** VERSION on the dev server, whose files are not content-hashed. */
export const DEV_SERVER_VERSION = "dev";

/** Source folders (relative to the Vite root) the dev server's SHELL precaches. */
const DEV_SHELL_SOURCE_FOLDERS = ["src", "assets"];

/** Files the dev server's SHELL leaves out: tests never load in the app. */
const DEV_SHELL_EXCLUDED_FILE = /\.test\.js$/;

/** Files directly in the Vite root that the dev server's SHELL precaches: stylesheets. */
const DEV_SHELL_ROOT_FILE = /\.css$/;

/** The site root's URL path, where the dev server serves a relative `base` from. */
const ROOT_URL_PATH = "/";

/** Response headers for the dev server's sw.js. */
const JAVASCRIPT_CONTENT_TYPE = "text/javascript; charset=utf-8";
const NO_CACHE = "no-cache";

/** Origin used only to parse the dev server's relative request URLs. */
const URL_PARSING_ORIGIN = "https://dev-server.invalid";

/**
 * Order two strings by their UTF-16 code units, as `Array#sort` does with no compare
 * function, but stated explicitly. Unlike `localeCompare`, this order does not change
 * with the machine's locale, so every machine lists and hashes a build the same way.
 * @param {string} firstText - one string
 * @param {string} secondText - another string
 * @returns {number} - negative, zero or positive, as required by Array#sort
 */
export const compareByCodeUnits = (firstText, secondText) =>
  Number(firstText > secondText) - Number(firstText < secondText);

/** Characters of the SHA-256 digest kept in VERSION. */
const VERSION_HASH_LENGTH = 12;

/** Prefix of an injected VERSION, so build caches are easy to recognise. */
const VERSION_PREFIX = "build-";

/** Entries that are always cached first: the page itself. */
const PAGE_ENTRIES = ["./", "./index.html"];

/** Built files that must not be precached (the worker, source maps). */
const NOT_PRECACHED = /(^|\/)sw\.js$|\.map$/;

/**
 * Turn built file names into the SHELL precache list.
 * @param {string[]} fileNames paths relative to dist/, e.g. "assets/app-1a2b.js"
 * @returns {string[]} "./"-relative URLs: the page first, then the files, sorted
 * @throws {TypeError} when fileNames is not an array of strings
 */
export function precacheUrls(fileNames) {
  if (
    !Array.isArray(fileNames) ||
    fileNames.some((name) => typeof name !== "string")
  )
    throw new TypeError("precacheUrls expects an array of file names");
  const files = fileNames
    .map((name) => name.replaceAll("\\", "/").replace(/^\.?\//, ""))
    .filter((name) => name && !NOT_PRECACHED.test(name))
    .map((name) => `./${name}`)
    .filter((url) => !PAGE_ENTRIES.includes(url));
  return [...PAGE_ENTRIES, ...[...new Set(files)].sort(compareByCodeUnits)];
}

/**
 * A short, stable hash of a build: the same files always give the same version.
 * @param {Record<string, string | Uint8Array>} contentsByFileName file name -> content
 * @returns {string} e.g. "build-3f9a1c0b2d4e"
 */
export function buildVersion(contentsByFileName) {
  const hash = createHash("sha256");
  for (const fileName of Object.keys(contentsByFileName).sort(
    compareByCodeUnits,
  )) {
    hash.update(fileName);
    hash.update("\0");
    hash.update(contentsByFileName[fileName]);
    hash.update("\0");
  }
  return VERSION_PREFIX + hash.digest("hex").slice(0, VERSION_HASH_LENGTH);
}

/**
 * Matches one top-level `const NAME = ...;` declaration of sw.js, over several lines
 * for an array (up to the first line that ends with ";").
 * @param {string} constantName - e.g. "SHELL"
 * @returns {RegExp} - the declaration's pattern
 * @throws {TypeError} when the name is not an upper-case constant name
 */
function constantDeclarationPattern(constantName) {
  if (!INJECTABLE_CONSTANT_NAME.test(constantName))
    throw new TypeError(`Not a constant name: ${constantName}`);
  return new RegExp(`^const ${constantName} = [\\s\\S]*?;$`, "m");
}

/**
 * Replace one `const NAME = ...;` declaration with a JSON value (arrays are written one
 * entry per line, so dist/sw.js stays readable).
 * @param {string} source - the service worker source
 * @param {string} constantName - e.g. "VERSION"
 * @param {unknown} value - the JSON-serializable value to write
 * @returns {string} - the source with that declaration replaced
 * @throws {Error} when the source does not declare the constant
 */
export function replaceConstantDeclaration(source, constantName, value) {
  const declaration = constantDeclarationPattern(constantName);
  if (!declaration.test(source))
    throw new Error(
      `${SERVICE_WORKER_FILE_NAME}: no "const ${constantName} = ...;" declaration`,
    );
  const serializedValue = Array.isArray(value)
    ? JSON.stringify(value, null, 2)
    : JSON.stringify(value);
  // A replacer function, so "$" in a value is never read as a replacement pattern.
  return source.replace(
    declaration,
    () => `const ${constantName} = ${serializedValue};`,
  );
}

/**
 * Write VERSION, SHELL, the stale-header constants (from src/serviceWorkerContract.js)
 * and the map caching settings into the sw.js source.
 * @param {string} source - the contents of frontend/sw.js
 * @param {{version: string, shell: string[],
 *   mapCaching?: import("./serviceWorkerMapSettings.js").MapCachingSettings}} build -
 *   the version, the precache list, and which map files may be kept (default: none)
 * @returns {string} - the service worker to serve
 * @throws {Error} when sw.js no longer declares one of the constants
 */
export function injectIntoServiceWorker(
  source,
  { version, shell, mapCaching = NO_MAP_CACHING },
) {
  const valuesByConstantName = {
    VERSION: version,
    SHELL: shell,
    STALE_RESPONSE_HEADER_NAME,
    STALE_RESPONSE_HEADER_VALUE,
    MAP_TILE_URL_PATTERN: mapCaching.tileUrlPattern,
    MAP_LIBRARY_URLS: [...mapCaching.libraryUrls],
  };
  return Object.entries(valuesByConstantName).reduce(
    (injectedSource, [constantName, value]) =>
      replaceConstantDeclaration(injectedSource, constantName, value),
    source,
  );
}

/**
 * Every file under a folder, as paths relative to it ("/"-separated).
 * @param {string} folder e.g. frontend/public
 * @returns {string[]} relative paths; [] when the folder does not exist
 */
export function listFiles(folder) {
  let entries;
  try {
    entries = readdirSync(folder, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(folder, path.join(entry.parentPath ?? entry.path, entry.name))
        .replaceAll("\\", "/"),
    );
}

/**
 * Content of every file in a Rollup bundle, keyed by file name.
 * @param {Record<string, {type: string, code?: string, source?: string | Uint8Array}>} bundle -
 *   the bundle Rollup hands to generateBundle (chunks carry `code`, assets `source`)
 * @returns {Record<string, string | Uint8Array>} - each file's content, by file name
 */
function bundleContents(bundle) {
  const contents = {};
  for (const [fileName, output] of Object.entries(bundle))
    contents[fileName] = output.type === "chunk" ? output.code : output.source;
  return contents;
}

/**
 * Vite plugin that emits dist/sw.js with the build's VERSION, SHELL, the shared
 * stale header and the map caching settings from frontend/.env. Only runs for
 * `vite build` (the dev server uses serviceWorkerDevServerPlugin).
 * @param {{sourcePath: string}} options - sourcePath: the hand-written sw.js
 * @returns {import("vite").Plugin} - the plugin to list in vite.config.mjs
 */
export function serviceWorkerPlugin({ sourcePath }) {
  let publicDir = "";
  let mapCaching = NO_MAP_CACHING;
  return {
    name: "triton-service-worker",
    apply: "build",
    // Run after Vite has emitted index.html, so it is part of the version hash.
    enforce: "post",
    configResolved(config) {
      publicDir = config.publicDir;
      mapCaching = mapCachingSettings(config.env);
    },
    generateBundle(_options, bundle) {
      const contents = bundleContents(bundle);
      for (const fileName of listFiles(publicDir))
        contents[fileName] = readFileSync(path.join(publicDir, fileName));
      const source = readFileSync(sourcePath, "utf8");
      this.emitFile({
        type: "asset",
        fileName: SERVICE_WORKER_FILE_NAME,
        source: injectIntoServiceWorker(source, {
          version: buildVersion(contents),
          shell: precacheUrls(Object.keys(contents)),
          mapCaching,
        }),
      });
    },
  };
}

/**
 * The files directly inside a folder (not in its sub-folders) whose names match.
 * @param {string} folder - e.g. the Vite root
 * @param {RegExp} fileNamePattern - which file names to keep, e.g. /\.css$/
 * @returns {string[]} - the matching file names; [] when the folder does not exist
 */
export function listTopLevelFiles(folder, fileNamePattern) {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && fileNamePattern.test(entry.name))
    .map((entry) => entry.name);
}

/**
 * The dev server's SHELL: the page, the public files, the root stylesheets and every
 * file under DEV_SHELL_SOURCE_FOLDERS, read from disk (tests left out).
 * @param {{rootDir: string, publicDir?: string}} folders - the Vite root and the
 *   public folder (its files are served at the root)
 * @returns {string[]} - "./"-relative URLs, the page first (see precacheUrls)
 * @throws {TypeError} when rootDir is not a non-empty string
 */
export function devShellUrls({ rootDir, publicDir } = {}) {
  if (typeof rootDir !== "string" || !rootDir)
    throw new TypeError("devShellUrls expects the Vite root folder");
  const sourceFiles = DEV_SHELL_SOURCE_FOLDERS.flatMap((folderName) =>
    listFiles(path.join(rootDir, folderName)).map(
      (fileName) => `${folderName}/${fileName}`,
    ),
  ).filter((fileName) => !DEV_SHELL_EXCLUDED_FILE.test(fileName));
  const publicFiles = publicDir ? listFiles(publicDir) : [];
  return precacheUrls([
    ...publicFiles,
    ...listTopLevelFiles(rootDir, DEV_SHELL_ROOT_FILE),
    ...sourceFiles,
  ]);
}

/**
 * The URL path the dev server serves the worker at, under Vite's `base`.
 * @param {string|undefined} basePath - Vite's base, e.g. "/" or "/app/"; a relative
 *   base such as "./" is served from "/" on the dev server
 * @returns {string} - e.g. "/sw.js"
 */
export function devServiceWorkerPath(basePath) {
  const absoluteBase =
    typeof basePath === "string" && basePath.startsWith(ROOT_URL_PATH)
      ? basePath
      : ROOT_URL_PATH;
  return path.posix.join(absoluteBase, SERVICE_WORKER_FILE_NAME);
}

/**
 * The path part of a request URL, or null when it cannot be parsed.
 * @param {string|undefined} requestUrl - e.g. "/sw.js?v=1"
 * @returns {string|null} - e.g. "/sw.js"
 */
function requestPathOf(requestUrl) {
  if (typeof requestUrl !== "string") return null;
  try {
    return new URL(requestUrl, URL_PARSING_ORIGIN).pathname;
  } catch {
    return null;
  }
}

/**
 * Connect middleware that answers the worker's URL with the dev version of sw.js, read
 * from disk on every request, so edits and moved files show up without a restart.
 * @param {{sourcePath: string, workerPath: string, rootDir: string,
 *   publicDir?: string,
 *   mapCaching?: import("./serviceWorkerMapSettings.js").MapCachingSettings}} options -
 *   the hand-written sw.js, the URL path to answer, the Vite root and public folder, and
 *   which map files the worker may keep (default: none)
 * @returns {(request: {url?: string}, response: object, next: Function) => void} - the
 *   middleware (other requests go on to `next`; a failure is passed to it)
 */
export function devServiceWorkerMiddleware({
  sourcePath,
  workerPath,
  rootDir,
  publicDir,
  mapCaching = NO_MAP_CACHING,
}) {
  return (request, response, next) => {
    if (requestPathOf(request?.url) !== workerPath) return next();
    let workerSource;
    try {
      workerSource = injectIntoServiceWorker(readFileSync(sourcePath, "utf8"), {
        version: DEV_SERVER_VERSION,
        shell: devShellUrls({ rootDir, publicDir }),
        mapCaching,
      });
    } catch (error) {
      return next(error);
    }
    response.setHeader("Content-Type", JAVASCRIPT_CONTENT_TYPE);
    response.setHeader("Cache-Control", NO_CACHE);
    response.end(workerSource);
  };
}

/**
 * Vite plugin that serves sw.js on the dev server with the shared constants and a
 * SHELL derived from the source folders (see devShellUrls). Builds use
 * serviceWorkerPlugin instead.
 * @param {{sourcePath: string}} options - sourcePath: the hand-written sw.js
 * @returns {import("vite").Plugin} - the plugin to list in vite.config.mjs
 */
export function serviceWorkerDevServerPlugin({ sourcePath }) {
  let resolvedConfig = null;
  return {
    name: "triton-service-worker-dev-server",
    apply: "serve",
    configResolved(config) {
      resolvedConfig = config;
    },
    configureServer(server) {
      // Added now (not in a returned hook), so it runs before Vite's own static file
      // middleware would serve sw.js unchanged.
      server.middlewares.use(
        devServiceWorkerMiddleware({
          sourcePath,
          workerPath: devServiceWorkerPath(resolvedConfig?.base),
          rootDir: resolvedConfig?.root ?? path.dirname(sourcePath),
          publicDir: resolvedConfig?.publicDir,
          mapCaching: mapCachingSettings(resolvedConfig?.env),
        }),
      );
    },
  };
}
