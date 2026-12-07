/**
 * Size budget for what a first visit downloads, checked after `npm run build`
 * (`npm run check-bundle-budget`, run by the frontend CI job).
 *
 * The app loads one JavaScript file up front, dist/assets/index-<hash>.js; every view
 * and library that is not needed for the first paint is split into its own chunk and
 * loaded on demand. The service worker (dist/sw.js) is downloaded on every visit too.
 * A budget on their gzip sizes catches an import that accidentally pulls a lazy chunk
 * (a view, Leaflet's cluster plugin, the AT Protocol login libraries) into the first
 * download, and slow growth that nobody notices one commit at a time.
 *
 * Sizes are measured with Node's gzip at its default level, about what a web server
 * sends. Vite's build log prints a slightly larger gzip figure for the same file, so
 * compare against this script's output, not Vite's.
 *
 * To raise a budget, change it here in its own commit that says why the first
 * download has to grow (see CONTRIBUTING.md, "Offline support and performance").
 * @module bundleBudget
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { SERVICE_WORKER_FILE_NAME } from "./serviceWorkerBuild.js";

/** The build output folder, relative to frontend/ (vite.config.mjs build.outDir). */
export const BUILD_OUTPUT_FOLDER = "dist";

/** Folder inside the build output where Vite writes the hashed chunks. */
const BUILD_ASSETS_FOLDER = "assets";

/** The entry chunk's file name: index-<content hash>.js. */
const MAIN_CHUNK_FILE_NAME = /^index-[\w-]+\.js$/;

/**
 * Largest gzip size of the main chunk, in bytes. It was 31,405 bytes when the budget
 * was added (33,000). Raised to 35,000 when groups (#17), the login avatar and badge
 * (#3) and the map and date UI (#13) landed together at 33,902 bytes, after My
 * subscriptions and the calendar, suggestion list and map camera became lazy: about
 * 1.1 kB of room for small features, while an accidental eager import of even the
 * smaller lazy views (detail or compose, about 5.6 kB each) still fails.
 */
export const MAIN_CHUNK_GZIP_BUDGET_BYTES = 36_000;

/**
 * Largest gzip size of dist/sw.js, in bytes. It was 3,924 bytes when the budget was
 * added (4,500). Raised to 6,500 when offline map tiles (#30) brought it to 5,830
 * bytes: dist/sw.js is left unminified on purpose (readable in the browser's devtools),
 * so most of that growth is its comments, and the worker downloads in the background
 * after the first paint. Its precache list grows by a few dozen bytes with each new
 * chunk, so this leaves room for about a dozen more chunks before someone has to look
 * again.
 */
export const SERVICE_WORKER_GZIP_BUDGET_BYTES = 6_500;

/** Process exit codes for the command-line check. */
const EXIT_CODE_WITHIN_BUDGET = 0;
const EXIT_CODE_OVER_BUDGET = 1;

/**
 * The gzip size of some file contents, as a web server would send them.
 * @param {Buffer|string} fileContents - the file's bytes or text
 * @returns {number} - the gzipped size in bytes
 */
export function gzipSizeInBytes(fileContents) {
  return gzipSync(fileContents).length;
}

/**
 * The path of the main (entry) chunk in a build's assets folder.
 * @param {string} buildOutputPath - the build output folder, e.g. "frontend/dist"
 * @returns {string} - the path of its only index-<hash>.js file
 * @throws {Error} - when there is no build, or not exactly one main chunk
 */
export function findMainChunkPath(buildOutputPath) {
  const assetsPath = path.join(buildOutputPath, BUILD_ASSETS_FOLDER);
  let assetFileNames;
  try {
    assetFileNames = readdirSync(assetsPath);
  } catch (readError) {
    throw new Error(
      `No build in ${assetsPath} (${readError.code}): run \`npm run build\` first.`,
      { cause: readError },
    );
  }
  const mainChunkNames = assetFileNames.filter((fileName) =>
    MAIN_CHUNK_FILE_NAME.test(fileName),
  );
  if (mainChunkNames.length !== 1) {
    throw new Error(
      `Expected one index-<hash>.js in ${assetsPath}, found ${mainChunkNames.length}.`,
    );
  }
  return path.join(assetsPath, mainChunkNames[0]);
}

/**
 * The files a first visit downloads that have a budget, with their limits.
 * @param {string} buildOutputPath - the build output folder
 * @returns {{label: string, filePath: string, budgetBytes: number}[]} - one per file
 */
export function budgetedFiles(buildOutputPath) {
  return [
    {
      label: "main chunk",
      filePath: findMainChunkPath(buildOutputPath),
      budgetBytes: MAIN_CHUNK_GZIP_BUDGET_BYTES,
    },
    {
      label: "service worker",
      filePath: path.join(buildOutputPath, SERVICE_WORKER_FILE_NAME),
      budgetBytes: SERVICE_WORKER_GZIP_BUDGET_BYTES,
    },
  ];
}

/**
 * Measures each budgeted file and compares it with its budget.
 * @param {{label: string, filePath: string, budgetBytes: number}[]} files - the files
 *   to measure (see budgetedFiles)
 * @returns {{label: string, filePath: string, budgetBytes: number,
 *   gzipBytes: number, withinBudget: boolean}[]} - one result per file
 */
export function measureAgainstBudgets(files) {
  return files.map((budgetedFile) => {
    const gzipBytes = gzipSizeInBytes(readFileSync(budgetedFile.filePath));
    return {
      ...budgetedFile,
      gzipBytes,
      withinBudget: gzipBytes <= budgetedFile.budgetBytes,
    };
  });
}

/**
 * One log line per measured file, saying whether it fits its budget.
 * @param {{label: string, filePath: string, budgetBytes: number,
 *   gzipBytes: number, withinBudget: boolean}[]} results - from measureAgainstBudgets
 * @returns {string[]} - e.g. "ok   main chunk (dist/assets/index-x.js): 31405 / 33000 bytes gzip"
 */
export function describeBudgetResults(results) {
  return results.map(
    ({ label, filePath, budgetBytes, gzipBytes, withinBudget }) =>
      `${withinBudget ? "ok  " : "OVER"} ${label} (${filePath}): ` +
      `${gzipBytes} / ${budgetBytes} bytes gzip`,
  );
}

/**
 * Checks a build against the budgets and logs the result of each file.
 * @param {string} buildOutputPath - the build output folder
 * @param {{log: Function, error: Function}} logger - where to write (e.g. console)
 * @returns {number} - the process exit code: 0 within budget, 1 over or no build
 */
export function runBundleBudgetCheck(buildOutputPath, logger) {
  let results;
  try {
    results = measureAgainstBudgets(budgetedFiles(buildOutputPath));
  } catch (measureError) {
    logger.error(`Bundle budget: ${measureError.message}`);
    return EXIT_CODE_OVER_BUDGET;
  }
  for (const line of describeBudgetResults(results)) logger.log(line);
  if (results.every((result) => result.withinBudget)) {
    return EXIT_CODE_WITHIN_BUDGET;
  }
  logger.error(
    "Bundle budget exceeded: keep the first download small (lazy-load what the " +
      "first paint does not need), or raise the budget deliberately in " +
      "build/bundleBudget.js (see CONTRIBUTING.md).",
  );
  return EXIT_CODE_OVER_BUDGET;
}

/**
 * Whether this module is the script Node was started with (`node build/bundleBudget.js`)
 * rather than a module a test imported.
 * @param {string} moduleUrl - this module's import.meta.url
 * @param {string|undefined} startedScriptPath - process.argv[1]
 * @returns {boolean} - true when run from the command line
 */
export function isRunAsScript(moduleUrl, startedScriptPath) {
  if (!startedScriptPath) return false;
  return fileURLToPath(moduleUrl) === path.resolve(startedScriptPath);
}

if (isRunAsScript(import.meta.url, process.argv[1])) {
  process.exitCode = runBundleBudgetCheck(BUILD_OUTPUT_FOLDER, console);
}
