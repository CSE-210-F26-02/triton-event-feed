import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DEMO_FOLDER = resolve(__dirname, "../auth/demo");

/**
 * The local files a demo file refers to (relative imports, scripts and stylesheets).
 * @param {string} fileName - a file in auth/demo/
 * @returns {string[]} - the absolute paths it refers to
 */
function localReferences(fileName) {
  const source = readFileSync(resolve(DEMO_FOLDER, fileName), "utf8");
  const references = [
    ...source.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g),
    ...source.matchAll(/(?:src|href)="(\.{0,2}\/?[^":]+\.(?:js|css))"/g),
  ].map((match) => match[1]);
  return references.map((reference) =>
    resolve(dirname(resolve(DEMO_FOLDER, fileName)), reference),
  );
}

describe("auth/demo (the login demo page: OAuth and app password)", () => {
  it.each(["loginDemo.js", "loginDemoPage.js", "login.html"])(
    "every local file %s refers to exists",
    (fileName) => {
      const references = localReferences(fileName);
      expect(references.length).toBeGreaterThan(0);
      for (const reference of references)
        expect(existsSync(reference), reference).toBe(true);
    },
  );

  it("offers both logins, and hides the app password as it is typed", () => {
    const page = readFileSync(resolve(DEMO_FOLDER, "login.html"), "utf8");
    expect(page).toContain('id="bsky-oauth-login"');
    expect(page).toContain('id="password-login"');
    expect(page).toMatch(/type="password"\s+id="app-pw"/);
  });
});
