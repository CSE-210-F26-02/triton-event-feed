import { readFileSync } from "node:fs";
import eslintJavascript from "@eslint/js";
import globals from "globals";
import { defineConfig } from "eslint/config";
import jsdoc from "eslint-plugin-jsdoc";

/**
 * Abbreviations a newcomer cannot guess, refused in every name. Read from
 * shared/naming-abbreviations.json, which backend/tests/test_naming.py reads too, so
 * both stacks refuse exactly the same words.
 */
const ABBREVIATIONS = JSON.parse(
  readFileSync(
    new URL("../shared/naming-abbreviations.json", import.meta.url),
    "utf8",
  ),
).abbreviations;

/**
 * Files written before the JSDoc rules were enforced that do not pass them yet. The
 * rules are errors everywhere else, including every new file. Fix a file's JSDoc,
 * then delete it from this list (`npm run lint` shows what is missing); never add one.
 */
const JSDOC_BACKLOG = [
  "auth/auth.js",
  "auth/demo/auth_test.js",
  "src/api.js",
  "src/app.js",
  "src/config.js",
  "src/devWriter.js",
  "src/dom.js",
  "src/filters.js",
  "src/format.js",
  "src/lexicon/eventView.js",
  "src/login/appPasswordLogin.js",
  "src/login/deferredLoginMethods.js",
  "src/login/loginMethod.js",
  "src/login/loginMethods.js",
  "src/login/oauthLogin.js",
  "src/notifications.js",
  "src/repoRecords.js",
  "src/router.js",
  "src/stubs/mockApi.js",
  "src/stubs/mockPds.js",
  "src/subscriptionController.js",
  "src/subscriptions.js",
  "src/util.js",
  "src/views/composeView.js",
  "src/views/detailView.js",
  "src/views/filterBar.js",
  "src/views/listView.js",
  "src/views/loginView.js",
  "src/views/mapView.js",
  "src/views/subscriptionsView.js",
];

/**
 * The CLAUDE.md JSDoc rule as lint rules: every function declaration, method and class
 * has a description, and every parameter and return value is typed and described.
 */
const JSDOC_RULES = {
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
      "prefer-const": "error",
      // Names must say what a value is, so someone new to the project can tell its
      // purpose from the name and the code around it: `event`, not `e` or `ev`.
      // Same rule as backend/tests/test_naming.py. Property names are exempt
      // because some are fixed by others: the AppView's `q` query parameter,
      // Leaflet's `window.L`.
      "id-length": [
        "error",
        { min: 3, properties: "never", exceptions: ["id"] },
      ],
      // Cryptic abbreviations: spell them out (`message`, not `msg`).
      "id-denylist": ["error", ...ABBREVIATIONS],
      // `const { uri: _uri, ...rest } = event` drops a field on purpose; a leading
      // underscore marks any other intentionally unused name.
      "no-unused-vars": [
        "error",
        {
          ignoreRestSiblings: true,
          varsIgnorePattern: "^_",
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    // JSDoc on the app's own code (tests are exempt: their names say what they check).
    files: ["src/**/*.js", "auth/**/*.js", "build/**/*.js", "sw.js"],
    ignores: JSDOC_BACKLOG,
    plugins: { jsdoc },
    rules: JSDOC_RULES,
  },
  {
    // Tests, build helpers and tool configs also run under Node (vitest, `node:fs`).
    files: [
      "tests/**/*.js",
      "src/**/*.test.js",
      "build/**/*.js",
      "*.config.{js,mjs}",
    ],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
]);
