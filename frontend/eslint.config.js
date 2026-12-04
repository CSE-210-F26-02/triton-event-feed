import eslintJavascript from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";
import jsdoc from "eslint-plugin-jsdoc";
import {
  FUNCTION_SIZE_RULES,
  JSDOC_RULES,
  MODERN_SYNTAX_RULES,
  NAMING_RULES,
  UNUSED_VARIABLE_RULE,
} from "./lintRules.js";

/**
 * Files written before the JSDoc rules were enforced that do not pass them yet. The
 * rules are errors everywhere else, including every new file. Fix a file's JSDoc,
 * then delete it from this list (`npm run lint` shows what is missing); never add one.
 * Empty now: every file passes. The list stays so the rule above has one place to live.
 */
const JSDOC_BACKLOG = [];

/** The app's own code (tests excluded), which the JSDoc and size rules cover. */
const APP_SOURCE_FILES = [
  "src/**/*.js",
  "auth/**/*.js",
  "build/**/*.js",
  "sw.js",
  "lintRules.js",
];

export default defineConfig([
  {
    ignores: ["node_modules/**", "coverage/**", "dist/**"],
  },
  {
    // The app runs in the browser (sw.js runs in a service worker, whose globals such
    // as `self` and `caches` are part of the browser set).
    files: ["**/*.{js,mjs,cjs}"],
    // The plugin key "js" is fixed: "js/recommended" below refers to it.
    plugins: { js: eslintJavascript },
    extends: ["js/recommended"],
    languageOptions: { globals: globals.browser },
    rules: {
      semi: "error",
      // Modern ES syntax, naming and unused-variable rules shared by both folders.
      ...MODERN_SYNTAX_RULES,
      // Naming, unused-variable rules shared with e2e/ (see lintRules.js).
      ...NAMING_RULES,
      ...UNUSED_VARIABLE_RULE,
    },
  },
  {
    // JSDoc on the app's own code (tests are exempt: their names say what they check).
    files: APP_SOURCE_FILES,
    ignores: JSDOC_BACKLOG,
    plugins: { jsdoc },
    rules: JSDOC_RULES,
  },
  {
    // Function size on the app's own code. Tests are exempt: a `describe` callback is
    // one long function by design (it groups many short `it` cases), and each case's
    // length is set by the scenario it spells out step by step.
    files: APP_SOURCE_FILES,
    rules: FUNCTION_SIZE_RULES,
  },
  {
    // Tests, build helpers and tool configs also run under Node (vitest, `node:fs`).
    files: [
      "tests/**/*.js",
      "src/**/*.test.js",
      "build/**/*.js",
      "*.config.{js,mjs}",
      "lintRules.js",
    ],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
]);
