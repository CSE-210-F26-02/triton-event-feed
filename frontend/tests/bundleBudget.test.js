// @vitest-environment node
// The budget check is a Node script run after `npm run build`, so it is tested in Node.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  BUILD_OUTPUT_FOLDER,
  MAIN_CHUNK_GZIP_BUDGET_BYTES,
  SERVICE_WORKER_GZIP_BUDGET_BYTES,
  budgetedFiles,
  describeBudgetResults,
  findMainChunkPath,
  gzipSizeInBytes,
  isRunAsScript,
  measureAgainstBudgets,
  runBundleBudgetCheck,
} from "../build/bundleBudget.js";

/** Small file contents, far under every budget. */
const SMALL_FILE_CONTENTS = "console.log('hello');\n";

/**
 * Random text that gzip cannot shrink much, for a file over a budget.
 * @param {number} byteCount - how many characters to produce
 * @returns {string} - text whose gzip size is close to byteCount
 */
function incompressibleText(byteCount) {
  return Array.from({ length: byteCount }, () =>
    String.fromCharCode(33 + Math.floor(Math.random() * 90)),
  ).join("");
}

/**
 * A fake build output folder with the given main chunk and service worker.
 * @param {object} contents - the files to write
 * @param {string[]} [contents.mainChunkNames] - names of index-*.js files in assets/
 * @param {string} [contents.mainChunkText] - text of each main chunk
 * @param {string} [contents.serviceWorkerText] - text of sw.js
 * @returns {string} - the folder's path
 */
function fakeBuildOutput({
  mainChunkNames = ["index-AbC123_x.js"],
  mainChunkText = SMALL_FILE_CONTENTS,
  serviceWorkerText = SMALL_FILE_CONTENTS,
} = {}) {
  const buildOutputPath = mkdtempSync(path.join(tmpdir(), "bundle-budget-"));
  const assetsPath = path.join(buildOutputPath, "assets");
  mkdirSync(assetsPath);
  writeFileSync(path.join(assetsPath, "detailView-Zz9.js"), "lazy");
  writeFileSync(path.join(assetsPath, "index.css"), "body{}");
  for (const chunkName of mainChunkNames) {
    writeFileSync(path.join(assetsPath, chunkName), mainChunkText);
  }
  writeFileSync(path.join(buildOutputPath, "sw.js"), serviceWorkerText);
  return buildOutputPath;
}

/** A logger that records what the check writes. */
const recordingLogger = () => ({ log: vi.fn(), error: vi.fn() });

describe("bundle budget", () => {
  it("reads Vite's output folder", () => {
    expect(BUILD_OUTPUT_FOLDER).toBe("dist");
  });

  it("measures gzip size, smaller than the raw size for repetitive text", () => {
    const repetitiveText = "a".repeat(10_000);
    expect(gzipSizeInBytes(repetitiveText)).toBeGreaterThan(0);
    expect(gzipSizeInBytes(repetitiveText)).toBeLessThan(repetitiveText.length);
  });

  it("finds the one index-<hash>.js chunk among the other assets", () => {
    const buildOutputPath = fakeBuildOutput();
    expect(findMainChunkPath(buildOutputPath)).toBe(
      path.join(buildOutputPath, "assets", "index-AbC123_x.js"),
    );
  });

  it("refuses a build with no main chunk or with two of them", () => {
    expect(() =>
      findMainChunkPath(fakeBuildOutput({ mainChunkNames: [] })),
    ).toThrow(/found 0/);
    expect(() =>
      findMainChunkPath(
        fakeBuildOutput({ mainChunkNames: ["index-one.js", "index-two.js"] }),
      ),
    ).toThrow(/found 2/);
  });

  it("explains a missing build", () => {
    const emptyFolder = mkdtempSync(path.join(tmpdir(), "bundle-budget-"));
    expect(() => findMainChunkPath(emptyFolder)).toThrow(/npm run build/);
  });

  it("budgets the main chunk and the service worker", () => {
    const buildOutputPath = fakeBuildOutput();
    expect(budgetedFiles(buildOutputPath)).toEqual([
      {
        label: "main chunk",
        filePath: path.join(buildOutputPath, "assets", "index-AbC123_x.js"),
        budgetBytes: MAIN_CHUNK_GZIP_BUDGET_BYTES,
      },
      {
        label: "service worker",
        filePath: path.join(buildOutputPath, "sw.js"),
        budgetBytes: SERVICE_WORKER_GZIP_BUDGET_BYTES,
      },
    ]);
  });

  it("keeps the budgets near the sizes they were set at", () => {
    expect(MAIN_CHUNK_GZIP_BUDGET_BYTES).toBe(36_000);
    expect(SERVICE_WORKER_GZIP_BUDGET_BYTES).toBe(6_500);
  });

  it("accepts a file exactly at its budget and refuses one byte over", () => {
    const buildOutputPath = fakeBuildOutput();
    const [mainChunk] = budgetedFiles(buildOutputPath);
    const exactSize = gzipSizeInBytes(SMALL_FILE_CONTENTS);
    const [atBudget] = measureAgainstBudgets([
      { ...mainChunk, budgetBytes: exactSize },
    ]);
    const [overBudget] = measureAgainstBudgets([
      { ...mainChunk, budgetBytes: exactSize - 1 },
    ]);
    expect(atBudget).toMatchObject({
      gzipBytes: exactSize,
      withinBudget: true,
    });
    expect(overBudget.withinBudget).toBe(false);
  });

  it("describes each result on one line", () => {
    const lines = describeBudgetResults([
      {
        label: "main chunk",
        filePath: "dist/assets/index-x.js",
        budgetBytes: 33000,
        gzipBytes: 31405,
        withinBudget: true,
      },
      {
        label: "service worker",
        filePath: "dist/sw.js",
        budgetBytes: 4500,
        gzipBytes: 5000,
        withinBudget: false,
      },
    ]);
    expect(lines).toEqual([
      "ok   main chunk (dist/assets/index-x.js): 31405 / 33000 bytes gzip",
      "OVER service worker (dist/sw.js): 5000 / 4500 bytes gzip",
    ]);
  });

  it("passes a small build", () => {
    const logger = recordingLogger();
    expect(runBundleBudgetCheck(fakeBuildOutput(), logger)).toBe(0);
    expect(logger.log).toHaveBeenCalledTimes(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("fails a build whose main chunk is over budget", () => {
    const logger = recordingLogger();
    const buildOutputPath = fakeBuildOutput({
      mainChunkText: incompressibleText(MAIN_CHUNK_GZIP_BUDGET_BYTES * 2),
    });
    expect(runBundleBudgetCheck(buildOutputPath, logger)).toBe(1);
    expect(logger.log.mock.calls[0][0]).toMatch(/^OVER main chunk/);
    expect(logger.error.mock.calls[0][0]).toMatch(/raise the budget/);
  });

  it("fails a build whose service worker is over budget", () => {
    const logger = recordingLogger();
    const buildOutputPath = fakeBuildOutput({
      serviceWorkerText: incompressibleText(
        SERVICE_WORKER_GZIP_BUDGET_BYTES * 2,
      ),
    });
    expect(runBundleBudgetCheck(buildOutputPath, logger)).toBe(1);
    expect(logger.log.mock.calls[1][0]).toMatch(/^OVER service worker/);
  });

  it("fails, with a message, when there is no build", () => {
    const logger = recordingLogger();
    const emptyFolder = mkdtempSync(path.join(tmpdir(), "bundle-budget-"));
    expect(runBundleBudgetCheck(emptyFolder, logger)).toBe(1);
    expect(logger.error.mock.calls[0][0]).toMatch(/npm run build/);
  });

  it("fails, with a message, when the service worker is missing", () => {
    const logger = recordingLogger();
    const buildOutputPath = fakeBuildOutput();
    const [mainChunk] = budgetedFiles(buildOutputPath);
    const missingFile = { ...mainChunk, filePath: `${buildOutputPath}/no.js` };
    expect(() => measureAgainstBudgets([missingFile])).toThrow(/ENOENT/);
    expect(
      runBundleBudgetCheck(path.join(buildOutputPath, "missing"), logger),
    ).toBe(1);
  });

  it("runs the check only when started as a script", () => {
    const scriptPath = path.resolve("build", "bundleBudget.js");
    const moduleUrl = pathToFileURL(scriptPath).href;
    expect(isRunAsScript(moduleUrl, scriptPath)).toBe(true);
    expect(isRunAsScript(moduleUrl, "node_modules/vitest/vitest.mjs")).toBe(
      false,
    );
    expect(isRunAsScript(moduleUrl, undefined)).toBe(false);
  });
});
