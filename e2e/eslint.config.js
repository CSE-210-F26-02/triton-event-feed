// Lint rules for the end-to-end stories: the same naming, JSDoc and function-size rules
// as the app (frontend/lintRules.js), so story helpers read like the code they test.
// The lint tools are dev dependencies of this folder at the exact versions
// frontend/package-lock.json installs, so CI's e2e job lints with the same tools
// without installing the frontend first.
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
} from "../frontend/lintRules.js";

/**
 * Story helpers and tool configs: every file except the `*.spec.js` stories. Stories
 * are exempt from the JSDoc and size rules, as the frontend's unit tests are: each
 * `test(...)` title says what it checks, and its length is set by the scenario it
 * walks through step by step.
 */
const HELPER_FILES = ["*.js", "tests/**/*.js"];
const STORY_FILES = ["tests/**/*.spec.js"];

export default defineConfig([
  {
    ignores: ["node_modules/**", "test-results/**", "playwright-report/**"],
  },
  {
    // Stories run under Node (Playwright's runner); `page.evaluate` callbacks run in
    // the browser, so both sets of globals are known.
    files: ["**/*.{js,mjs,cjs}"],
    // The plugin key "js" is fixed: "js/recommended" below refers to it.
    plugins: { js: eslintJavascript },
    extends: ["js/recommended"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      semi: "error",
      // Modern ES syntax, naming and unused-variable rules shared by both folders.
      ...MODERN_SYNTAX_RULES,
      ...NAMING_RULES,
      ...UNUSED_VARIABLE_RULE,
    },
  },
  {
    files: HELPER_FILES,
    ignores: STORY_FILES,
    plugins: { jsdoc },
    rules: { ...JSDOC_RULES, ...FUNCTION_SIZE_RULES },
  },
]);
