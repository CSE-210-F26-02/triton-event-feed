import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PRODUCT_NAME } from "../src/productName.js";

/** The frontend folder, which holds the static files that spell the name out. */
const FRONTEND_DIRECTORY = resolve(import.meta.dirname, "..");
/** The repo root, which holds the OAuth client metadata shared with the backend. */
const REPOSITORY_ROOT = resolve(FRONTEND_DIRECTORY, "..");

/**
 * Read a file under the frontend folder as text.
 * @param {string} relativePath - the path inside frontend/
 * @returns {string} - the file's text
 */
const readFrontendFile = (relativePath) =>
  readFileSync(resolve(FRONTEND_DIRECTORY, relativePath), "utf8");

describe("PRODUCT_NAME", () => {
  it("is a non-empty name", () => {
    expect(typeof PRODUCT_NAME).toBe("string");
    expect(PRODUCT_NAME.trim()).not.toBe("");
  });

  it("is the page title and header in index.html", () => {
    const pageHtml = readFrontendFile("index.html");
    expect(pageHtml).toMatch(new RegExp(`<title>${PRODUCT_NAME}\\b`));
    expect(pageHtml).toContain(
      `<span class="site-title__text">${PRODUCT_NAME}</span>`,
    );
  });

  it("is the installed app's name in the web manifest", () => {
    const manifest = JSON.parse(
      readFrontendFile("public/manifest.webmanifest"),
    );
    expect(manifest.name).toBe(PRODUCT_NAME);
  });

  it("is the client name the OAuth consent page shows", () => {
    const clientMetadata = JSON.parse(
      readFileSync(
        resolve(REPOSITORY_ROOT, "shared/oauth-client-metadata.json"),
        "utf8",
      ),
    );
    expect(clientMetadata.client_name).toBe(PRODUCT_NAME);
  });

  it("is never the retired name in any static file", () => {
    const retiredName = "Community Map";
    for (const relativePath of [
      "index.html",
      "public/manifest.webmanifest",
      "auth/demo/login.html",
    ]) {
      expect(readFrontendFile(relativePath)).not.toContain(retiredName);
    }
  });
});
