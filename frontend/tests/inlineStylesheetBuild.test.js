import { describe, expect, it } from "vitest";
import {
  INLINE_STYLESHEET_BUILD_CONFIG,
  MAX_INLINE_STYLESHEET_BYTES,
  canInlineStylesheet,
  inlineStylesheetPlugin,
  inlineStylesheets,
  isReferencedElsewhere,
  linkedStylesheetFileName,
  readTagAttributes,
} from "../build/inlineStylesheetBuild.js";

const BASE = "/";
const CSS_FILE = "assets/index-a1b2.css";
const CSS =
  ".site-title{color:#142b49}body::before{background:url(/assets/bg-1.webp)}";
const LINK = `<link rel="stylesheet" crossorigin href="/${CSS_FILE}">`;
const PAGE = `<html><head><script type="module" src="/assets/index-c3.js"></script>\n${LINK}</head><body></body></html>`;

/**
 * A minimal Rollup output bundle with one script and the given CSS asset.
 * @param {string|Uint8Array} cssSource - the CSS file's content
 * @param {string} [scriptCode] - the script chunk's code
 * @returns {Record<string, object>} - the bundle
 */
function bundleWith(cssSource, scriptCode = "console.log(1)") {
  return {
    [CSS_FILE]: { type: "asset", fileName: CSS_FILE, source: cssSource },
    "assets/index-c3.js": { type: "chunk", code: scriptCode },
    "index.html": { type: "asset", source: PAGE },
  };
}

describe("readTagAttributes and linkedStylesheetFileName", () => {
  it("reads attributes in any order and case", () => {
    expect(readTagAttributes('<LINK HREF="/a.css" Rel="Stylesheet">')).toEqual({
      href: "/a.css",
      rel: "Stylesheet",
    });
  });

  it("finds the bundle file of a stylesheet link under the base", () => {
    expect(linkedStylesheetFileName(LINK, BASE)).toBe(CSS_FILE);
    expect(
      linkedStylesheetFileName(
        '<link href="/app/assets/x.css" rel="stylesheet">',
        "/app/",
      ),
    ).toBe("assets/x.css");
  });

  it("ignores other links and stylesheets from elsewhere", () => {
    for (const tag of [
      '<link rel="manifest" href="/manifest.webmanifest">',
      '<link rel="preload" as="style" href="https://unpkg.com/leaflet.css">',
      '<link rel="stylesheet" href="https://unpkg.com/leaflet.css">',
      '<link rel="stylesheet">',
      '<link rel="stylesheet" href="/">',
    ])
      expect(linkedStylesheetFileName(tag, BASE), tag).toBeNull();
  });
});

describe("canInlineStylesheet", () => {
  it("accepts small CSS text", () => {
    expect(canInlineStylesheet(CSS)).toBe(true);
    expect(canInlineStylesheet("")).toBe(true);
  });

  it("refuses non-text, oversized CSS, and CSS that would close the <style>", () => {
    expect(canInlineStylesheet(null)).toBe(false);
    expect(canInlineStylesheet(42)).toBe(false);
    expect(
      canInlineStylesheet("a".repeat(MAX_INLINE_STYLESHEET_BYTES + 1)),
    ).toBe(false);
    expect(canInlineStylesheet('a::after{content:"</STYLE>"}')).toBe(false);
  });
});

describe("inlineStylesheets", () => {
  it("swaps the link for a <style> with the CSS, leaving the rest alone", () => {
    const { html, inlinedFileNames } = inlineStylesheets(
      PAGE,
      bundleWith(CSS),
      BASE,
    );
    expect(inlinedFileNames).toEqual([CSS_FILE]);
    expect(html).toContain(`<style>${CSS}</style>`);
    expect(html).not.toContain('rel="stylesheet"');
    expect(html).toContain('<script type="module" src="/assets/index-c3.js">');
  });

  it("decodes CSS held as bytes", () => {
    const { html } = inlineStylesheets(
      PAGE,
      bundleWith(new TextEncoder().encode(CSS)),
      BASE,
    );
    expect(html).toContain(`<style>${CSS}</style>`);
  });

  it("keeps the link when the CSS is too big or not in the bundle", () => {
    const tooBig = "a".repeat(MAX_INLINE_STYLESHEET_BYTES + 1);
    for (const bundle of [bundleWith(tooBig), {}, undefined]) {
      const { html, inlinedFileNames } = inlineStylesheets(PAGE, bundle, BASE);
      expect(html).toBe(PAGE);
      expect(inlinedFileNames).toEqual([]);
    }
  });
});

describe("isReferencedElsewhere", () => {
  it("is true only when another chunk or asset names the file", () => {
    expect(isReferencedElsewhere(bundleWith(CSS), CSS_FILE)).toBe(false);
    expect(
      isReferencedElsewhere(
        bundleWith(CSS, 'import("./index-a1b2.css")'),
        CSS_FILE,
      ),
    ).toBe(true);
  });
});

describe("inlineStylesheetPlugin", () => {
  /**
   * Run the plugin's index.html hook on PAGE.
   * @param {Record<string, object>} bundle - the bundle (changed in place)
   * @returns {string} - the new index.html
   */
  function runPlugin(bundle) {
    const plugin = inlineStylesheetPlugin();
    plugin.configResolved({ base: BASE });
    expect(plugin.apply).toBe("build");
    expect(plugin.transformIndexHtml.order).toBe("post");
    return plugin.transformIndexHtml.handler(PAGE, { bundle });
  }

  it("turns CSS code splitting off, so no lazy chunk asks for the deleted file", () => {
    // With code splitting on, Vite lists the entry's stylesheet among a lazy chunk's
    // dependencies (e.g. the event details), and loading the chunk requested the
    // inlined, deleted file: the server's JSON 404 was refused as a stylesheet.
    const plugin = inlineStylesheetPlugin();
    expect(plugin.config()).toBe(INLINE_STYLESHEET_BUILD_CONFIG);
    expect(INLINE_STYLESHEET_BUILD_CONFIG.build.cssCodeSplit).toBe(false);
  });

  it("inlines the CSS and drops the separate file from the build", () => {
    const bundle = bundleWith(CSS);
    expect(runPlugin(bundle)).toContain(`<style>${CSS}</style>`);
    expect(bundle[CSS_FILE]).toBeUndefined();
  });

  it("keeps the file when a script still loads it", () => {
    const bundle = bundleWith(CSS, 'import("./index-a1b2.css")');
    runPlugin(bundle);
    expect(bundle[CSS_FILE]).toBeDefined();
  });
});
