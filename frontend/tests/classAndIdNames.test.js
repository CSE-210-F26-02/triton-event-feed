// @vitest-environment node
// ESLint's Linter and jsdom's JSDOM both run under Node, so this test does too.
// Class names and ids are names too: CLAUDE.md asks every name to say what it is, so
// they may not contain the cryptic abbreviations in shared/naming-abbreviations.json
// (`.button`, not `.btn`). ESLint's id-denylist only sees JavaScript identifiers, so
// this test reads the stylesheet, the HTML pages and the class and id strings in src/.
import { readFileSync, readdirSync } from "node:fs";
import { Linter } from "eslint";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

/** The frontend folder, which every scanned path below is relative to. */
const FRONTEND_FOLDER_URL = new URL("../", import.meta.url);

const DENYLISTED_ABBREVIATIONS = new Set(
  JSON.parse(
    readFileSync(
      new URL("../shared/naming-abbreviations.json", FRONTEND_FOLDER_URL),
      "utf8",
    ),
  ).abbreviations,
);

const STYLESHEET_PATH = "styles.css";
const HTML_PAGE_PATHS = ["index.html", "auth/demo/login.html"];
const APP_SOURCE_FOLDER = "src";

/** Splits a name into words at hyphens, underscores and camelCase humps. */
const NAME_WORD_BOUNDARY = /[-_]+|(?<=[a-z0-9])(?=[A-Z])/;

/** One class or id name inside a class list, a selector or an id string. */
const NAME_TOKEN = /[A-Za-z_][\w-]*/g;

/** A class (`.name`) or id (`#name`) in a CSS selector. */
const CSS_SELECTOR_NAME = /[.#](-?[A-Za-z_][\w-]*)/g;

/** The text before each `{` in a stylesheet: a selector or an at-rule prelude. */
const CSS_RULE_PRELUDE = /([^{}]*)\{/g;

const CSS_COMMENT = /\/\*[\s\S]*?\*\//g;

/** HTML attributes whose values are class names or ids (or lists of them). */
const HTML_NAME_ATTRIBUTES = [
  "class",
  "id",
  "for",
  "aria-labelledby",
  "aria-describedby",
  "aria-controls",
];

/** Object keys (createElementTree attributes) whose string values are names. */
const NAME_PROPERTY_KEYS = new Set([...HTML_NAME_ATTRIBUTES, "className"]);

/** Element properties that hold a class list or an id when assigned. */
const NAME_ELEMENT_PROPERTIES = new Set(["className", "id", "htmlFor"]);

/** DOM methods whose string arguments are selectors, ids or class names. */
const NAME_TAKING_METHODS = new Set([
  "querySelector",
  "querySelectorAll",
  "closest",
  "matches",
  "getElementById",
  "add",
  "remove",
  "toggle",
  "contains",
  "replace",
]);

/** Methods in NAME_TAKING_METHODS that only take names when called on classList. */
const CLASS_LIST_ONLY_METHODS = new Set([
  "add",
  "remove",
  "toggle",
  "contains",
  "replace",
]);

/** Constants named like these hold a class name, an id or a selector. */
const NAME_CONSTANT_SUFFIX = /_(CLASS|ID|SELECTOR|SELECTORS)$/;

/**
 * The denylisted abbreviations a class name or id contains, word by word.
 * @param {string} name - a class name or id, e.g. "btn--primary"
 * @returns {string[]} - each denylisted word in the name (empty when the name is clear)
 */
function denylistedWordsIn(name) {
  return name
    .split(NAME_WORD_BOUNDARY)
    .map((word) => word.toLowerCase())
    .filter((word) => DENYLISTED_ABBREVIATIONS.has(word));
}

/**
 * The class names and ids used in a stylesheet's selectors (not its declarations, so
 * `url(icon.svg)` or `0.5rem` never count).
 * @param {string} stylesheetText - the CSS source
 * @returns {string[]} - every class name and id its selectors mention
 */
function namesInStylesheet(stylesheetText) {
  const withoutComments = stylesheetText.replace(CSS_COMMENT, "");
  return [...withoutComments.matchAll(CSS_RULE_PRELUDE)].flatMap(
    ([, prelude]) =>
      [...prelude.matchAll(CSS_SELECTOR_NAME)].map(([, name]) => name),
  );
}

/**
 * The class names and ids an HTML page sets or refers to.
 * @param {string} htmlText - the page's HTML
 * @returns {string[]} - every name in its class, id, for and aria id-list attributes
 */
function namesInHtml(htmlText) {
  const { document } = new JSDOM(htmlText).window;
  return HTML_NAME_ATTRIBUTES.flatMap((attributeName) =>
    [...document.querySelectorAll(`[${attributeName}]`)].flatMap((element) =>
      element.getAttribute(attributeName).split(/\s+/).filter(Boolean),
    ),
  );
}

/**
 * Whether an AST node gives its string descendants the meaning of class names or ids:
 * a `class:`/`id:` attribute, a `.className =` assignment, a selector or classList
 * call, or a constant such as `DETAIL_MAP_CLASS`.
 * @param {object} node - an ESTree node (an ancestor of a string literal)
 * @returns {boolean} - true when strings under it are names
 */
function isNameContext(node) {
  if (node.type === "Property") {
    const keyName = node.key.name ?? node.key.value;
    return NAME_PROPERTY_KEYS.has(keyName);
  }
  if (node.type === "AssignmentExpression") {
    return NAME_ELEMENT_PROPERTIES.has(node.left.property?.name);
  }
  if (node.type === "VariableDeclarator") {
    return NAME_CONSTANT_SUFFIX.test(node.id.name ?? "");
  }
  if (node.type === "CallExpression") {
    const methodName = node.callee.property?.name;
    if (!NAME_TAKING_METHODS.has(methodName)) return false;
    return (
      !CLASS_LIST_ONLY_METHODS.has(methodName) ||
      node.callee.object?.property?.name === "classList"
    );
  }
  return false;
}

/**
 * The text of every string (plain or the fixed parts of a template) that a JavaScript
 * module uses as a class name, id or selector. Parsed with ESLint's own parser
 * through an inline rule, so no regular expression has to understand JavaScript.
 * @param {string} sourceText - the module's source
 * @returns {string[]} - the class and id strings, e.g. "button button--primary"
 */
function nameStringsInJavascript(sourceText) {
  const nameStrings = [];
  const collectIfName = (node, text, context) => {
    // A quoted key such as "aria-controls" is an attribute name, not a value.
    const isPropertyKey =
      node.parent.type === "Property" && node.parent.key === node;
    const ancestors = context.sourceCode.getAncestors(node);
    if (
      typeof text === "string" &&
      !isPropertyKey &&
      ancestors.some(isNameContext)
    ) {
      nameStrings.push(text);
    }
  };
  const collectNameStringsRule = {
    create: (context) => ({
      Literal: (node) => collectIfName(node, node.value, context),
      TemplateElement: (node) =>
        collectIfName(node, node.value.cooked, context),
    }),
  };
  const linter = new Linter({ configType: "flat" });
  const lintProblems = linter.verify(sourceText, [
    {
      languageOptions: { ecmaVersion: "latest", sourceType: "module" },
      plugins: { names: { rules: { collect: collectNameStringsRule } } },
      rules: { "names/collect": "error" },
    },
  ]);
  const parseProblem = lintProblems.find((problem) => problem.fatal);
  if (parseProblem) throw new Error(`cannot parse: ${parseProblem.message}`);
  return nameStrings;
}

/**
 * The class names and ids in a JavaScript module's class, id and selector strings.
 * @param {string} sourceText - the module's source
 * @returns {string[]} - each name, one per token (selectors are split into names)
 */
function namesInJavascript(sourceText) {
  return nameStringsInJavascript(sourceText).flatMap((nameString) =>
    [...nameString.matchAll(NAME_TOKEN)].map(([token]) => token),
  );
}

/**
 * Every JavaScript file under a folder of the frontend, relative to the frontend.
 * @param {string} folderPath - the folder, relative to frontend/
 * @returns {string[]} - the .js file paths inside it, at any depth
 */
function javascriptFilesUnder(folderPath) {
  return readdirSync(new URL(`${folderPath}/`, FRONTEND_FOLDER_URL), {
    recursive: true,
  })
    .filter((relativePath) => relativePath.endsWith(".js"))
    .map((relativePath) => `${folderPath}/${relativePath}`);
}

/**
 * Reads a frontend file as text.
 * @param {string} relativePath - the path, relative to frontend/
 * @returns {string} - the file's contents
 */
function readFrontendFile(relativePath) {
  return readFileSync(new URL(relativePath, FRONTEND_FOLDER_URL), "utf8");
}

/**
 * The names that contain a denylisted abbreviation, described for the failure message.
 * @param {string} filePath - where the names came from
 * @param {string[]} names - the names found there
 * @returns {string[]} - one "file: name (words)" line per unclear name
 */
function unclearNamesReport(filePath, names) {
  return [...new Set(names)]
    .map((name) => ({ name, denylistedWords: denylistedWordsIn(name) }))
    .filter(({ denylistedWords }) => denylistedWords.length > 0)
    .map(
      ({ name, denylistedWords }) =>
        `${filePath}: ${name} (${denylistedWords.join(", ")})`,
    );
}

describe("class and id names", () => {
  it("splits names into words at hyphens, underscores and camelCase", () => {
    expect(denylistedWordsIn("btn--primary")).toEqual(["btn"]);
    expect(denylistedWordsIn("card__desc")).toEqual(["desc"]);
    expect(denylistedWordsIn("eventMsgArea")).toEqual(["msg"]);
    expect(denylistedWordsIn("button--primary")).toEqual([]);
    expect(denylistedWordsIn("description")).toEqual([]);
  });

  it("finds names in CSS selectors only, not in declarations or comments", () => {
    const stylesheet = `/* .btn */
      .card__title, #list > .chip:hover { background: url(icon.svg); margin: 0.5rem; }
      @media (min-width: 40rem) { .filters__row .button--gold { color: #ffcd00; } }`;
    expect(namesInStylesheet(stylesheet)).toEqual([
      "card__title",
      "list",
      "chip",
      "filters__row",
      "button--gold",
    ]);
  });

  it("finds class, id and id-reference names in HTML", () => {
    const page = `<main id="list" class="events  chips"><label for="query-input"
      aria-describedby="hint note">Search</label></main>`;
    expect(namesInHtml(page).sort()).toEqual(
      ["chips", "events", "hint", "list", "note", "query-input"].sort(),
    );
  });

  it("finds class and id strings in JavaScript, and nothing else", () => {
    const source = `
      const DETAIL_MAP_CLASS = "detail__map";
      const VARIANT_CLASS = Object.freeze({ primary: "button--primary" });
      const label = "Some user-facing desc text";
      createElementTree("button", { type: "button", class: \`button \${on ? "button--on" : ""}\`, "aria-controls": "menu-one" });
      element.className = "card";
      element.id = "detail-title";
      root.querySelector(".load-more, #toasts");
      element.classList.add("is-open");
      items.add("not-a-class");`;
    expect(namesInJavascript(source)).toEqual([
      "detail__map",
      "button--primary",
      "button",
      "button--on",
      "menu-one",
      "card",
      "detail-title",
      "load-more",
      "toasts",
      "is-open",
    ]);
  });

  it("reports a denylisted name with its file and the word to spell out", () => {
    expect(unclearNamesReport("styles.css", ["btn", "button", "btn"])).toEqual([
      "styles.css: btn (btn)",
    ]);
  });

  it("uses no denylisted abbreviation in the stylesheet's classes and ids", () => {
    const names = namesInStylesheet(readFrontendFile(STYLESHEET_PATH));
    expect(names.length).toBeGreaterThan(0);
    expect(unclearNamesReport(STYLESHEET_PATH, names)).toEqual([]);
  });

  it.each(HTML_PAGE_PATHS)(
    "uses no denylisted abbreviation in %s's classes and ids",
    (pagePath) => {
      const names = namesInHtml(readFrontendFile(pagePath));
      expect(names.length).toBeGreaterThan(0);
      expect(unclearNamesReport(pagePath, names)).toEqual([]);
    },
  );

  it("uses no denylisted abbreviation in the class and id strings in src/", () => {
    const sourcePaths = javascriptFilesUnder(APP_SOURCE_FOLDER);
    const namesPerFile = sourcePaths.map((sourcePath) => ({
      sourcePath,
      names: namesInJavascript(readFrontendFile(sourcePath)),
    }));
    expect(namesPerFile.flatMap(({ names }) => names).length).toBeGreaterThan(
      0,
    );
    const report = namesPerFile.flatMap(({ sourcePath, names }) =>
      unclearNamesReport(sourcePath, names),
    );
    expect(report).toEqual([]);
  });

  it("would have caught the old .btn class", () => {
    const oldButtonRule = ".btn--primary { color: white; }";
    const oldButtonSource = 'createElementTree("button", { class: "btn" });';
    expect(
      unclearNamesReport("old", namesInStylesheet(oldButtonRule)),
    ).toHaveLength(1);
    expect(
      unclearNamesReport("old", namesInJavascript(oldButtonSource)),
    ).toHaveLength(1);
  });
});
