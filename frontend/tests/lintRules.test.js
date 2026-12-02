// @vitest-environment node
// ESLint runs under Node, so these tests do too (no jsdom).
import { readFileSync } from "node:fs";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import {
  ABBREVIATIONS,
  FUNCTION_SIZE_RULES,
  NAMING_RULES,
} from "../lintRules.js";

const SHARED_ABBREVIATIONS = JSON.parse(
  readFileSync(
    new URL("../../shared/naming-abbreviations.json", import.meta.url),
    "utf8",
  ),
).abbreviations;

/**
 * Lint a snippet with only the given rules (no config file).
 * @param {string} sourceText - the code to lint
 * @param {object} rules - ESLint rules, as in a config's `rules`
 * @returns {Promise<string[]>} - the rule ids of every problem found
 */
async function ruleIdsReported(sourceText, rules) {
  const linter = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      languageOptions: { ecmaVersion: "latest", sourceType: "module" },
      rules,
    },
  });
  const [lintResult] = await linter.lintText(sourceText);
  return lintResult.messages.map((problem) => problem.ruleId);
}

/**
 * A function whose body has the given number of code lines, each preceded by a
 * comment line and followed by a blank line.
 * @param {number} bodyStatementCount - how many `total += 1;` lines the body has
 * @returns {string} - the function's source text
 */
function functionWithCodeLines(bodyStatementCount) {
  const commentedBodyLines = Array.from(
    { length: bodyStatementCount },
    () => "  // one more\n  total += 1;\n",
  );
  return `export function counter(total) {\n${commentedBodyLines.join("\n")}  return total;\n}\n`;
}

/** Statements a 50-code-line function body has besides its `total += 1;` lines. */
const SIGNATURE_RETURN_AND_CLOSING_LINES = 3;
const MAXIMUM_CODE_LINES = 50;

describe("lintRules", () => {
  it("refuses exactly the abbreviations in shared/naming-abbreviations.json", () => {
    expect(ABBREVIATIONS).toEqual(SHARED_ABBREVIATIONS);
    expect(NAMING_RULES["id-denylist"]).toEqual([
      "error",
      ...SHARED_ABBREVIATIONS,
    ]);
  });

  it("flags a denylisted or too-short name", async () => {
    const reported = await ruleIdsReported(
      "export const msg = 1;\nexport const ab = 2;\n",
      NAMING_RULES,
    );
    expect(reported).toEqual(["id-denylist", "id-length"]);
  });

  it("allows a 50-line function, not counting its comments and blank lines", async () => {
    const source = functionWithCodeLines(
      MAXIMUM_CODE_LINES - SIGNATURE_RETURN_AND_CLOSING_LINES,
    );
    expect(source.split("\n").length).toBeGreaterThan(MAXIMUM_CODE_LINES * 2);
    const reported = await ruleIdsReported(source, {
      "max-lines-per-function": FUNCTION_SIZE_RULES["max-lines-per-function"],
    });
    expect(reported).toEqual([]);
  });

  it("flags a function with 51 lines of code", async () => {
    const source = functionWithCodeLines(
      MAXIMUM_CODE_LINES - SIGNATURE_RETURN_AND_CLOSING_LINES + 1,
    );
    const reported = await ruleIdsReported(source, {
      "max-lines-per-function": FUNCTION_SIZE_RULES["max-lines-per-function"],
    });
    expect(reported).toEqual(["max-lines-per-function"]);
  });

  it("flags a function with too many statements, branches or nested blocks", async () => {
    const manyStatements = functionWithCodeLines(25);
    const manyBranches = `export function pick(value) {\n${Array.from(
      { length: 16 },
      (_unused, branchNumber) =>
        `  if (value === ${branchNumber}) return ${branchNumber};`,
    ).join("\n")}\n  return -1;\n}\n`;
    const deepNesting =
      "export function deep(flag) {\n  if (flag) { if (flag) { if (flag) { if (flag) { if (flag) { return 1; } } } } }\n  return 0;\n}\n";
    expect(
      await ruleIdsReported(manyStatements, {
        "max-statements": FUNCTION_SIZE_RULES["max-statements"],
      }),
    ).toEqual(["max-statements"]);
    expect(
      await ruleIdsReported(manyBranches, {
        complexity: FUNCTION_SIZE_RULES.complexity,
      }),
    ).toEqual(["complexity"]);
    expect(
      await ruleIdsReported(deepNesting, {
        "max-depth": FUNCTION_SIZE_RULES["max-depth"],
      }),
    ).toEqual(["max-depth"]);
  });
});
