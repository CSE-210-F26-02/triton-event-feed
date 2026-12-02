// The ESLint rules both JavaScript folders enforce: frontend/eslint.config.js and
// e2e/eslint.config.js import them from here, so the app and the end-to-end stories
// follow one set of naming, JSDoc and function-size rules. Plain data with no package
// imports, so e2e/ can load it without frontend/node_modules installed.
import { readFileSync } from "node:fs";

/**
 * Abbreviations a newcomer cannot guess, refused in every name. Read from
 * shared/naming-abbreviations.json, which backend/tests/test_naming.py reads too, so
 * every stack refuses exactly the same words.
 */
export const ABBREVIATIONS = JSON.parse(
  readFileSync(
    new URL("../shared/naming-abbreviations.json", import.meta.url),
    "utf8",
  ),
).abbreviations;

/**
 * Names must say what a value is, so someone new to the project can tell its purpose
 * from the name and the code around it: `event`, not `e` or `ev`. Same rule as
 * backend/tests/test_naming.py.
 */
export const NAMING_RULES = {
  // Property names are exempt because some are fixed by others: the AppView's `q`
  // query parameter, Leaflet's `window.L`.
  "id-length": ["error", { min: 3, properties: "never", exceptions: ["id"] }],
  // Cryptic abbreviations: spell them out (`message`, not `msg`).
  "id-denylist": ["error", ...ABBREVIATIONS],
};

/**
 * The CLAUDE.md JSDoc rule as lint rules: every function declaration, method and class
 * has a description, and every parameter and return value is typed and described.
 */
export const JSDOC_RULES = {
  "jsdoc/require-jsdoc": [
    "error",
    {
      require: {
        FunctionDeclaration: true,
        MethodDefinition: true,
        ClassDeclaration: true,
      },
    },
  ],
  "jsdoc/require-description": "error",
  "jsdoc/require-param": "error",
  "jsdoc/require-param-type": "error",
  "jsdoc/require-param-description": "error",
  "jsdoc/require-returns": "error",
  "jsdoc/require-returns-description": "error",
};

/**
 * CLAUDE.md: "Each function should be no more than 50 lines of code". Lines of code,
 * so blank lines and comments are not counted: the same file also asks for verbose
 * JSDoc and explanatory comments, and counting them would push authors to cut
 * documentation instead of code.
 */
const MAXIMUM_CODE_LINES_PER_FUNCTION = 50;

/**
 * Ceilings on how much one function does, a backstop for the "one responsibility"
 * rule. Every app function passed them when they were added (the busiest had 17
 * statements and a complexity of 15); ESLint's defaults (10 statements) flag dozens of
 * short, readable functions, so these limits catch growth without noise. Split a
 * function that hits one; never raise them to pass.
 */
const MAXIMUM_STATEMENTS_PER_FUNCTION = 20;
const MAXIMUM_CYCLOMATIC_COMPLEXITY = 15;
const MAXIMUM_BLOCK_NESTING_DEPTH = 4;

/** Size and shape limits for hand-written functions (see the constants above). */
export const FUNCTION_SIZE_RULES = {
  "max-lines-per-function": [
    "error",
    {
      max: MAXIMUM_CODE_LINES_PER_FUNCTION,
      skipBlankLines: true,
      skipComments: true,
    },
  ],
  "max-statements": ["error", MAXIMUM_STATEMENTS_PER_FUNCTION],
  complexity: ["error", MAXIMUM_CYCLOMATIC_COMPLEXITY],
  "max-depth": ["error", MAXIMUM_BLOCK_NESTING_DEPTH],
};

/**
 * `const { uri: _uri, ...rest } = event` drops a field on purpose; a leading underscore
 * marks any other intentionally unused name.
 */
export const UNUSED_VARIABLE_RULE = {
  "no-unused-vars": [
    "error",
    {
      ignoreRestSiblings: true,
      varsIgnorePattern: "^_",
      argsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    },
  ],
};
