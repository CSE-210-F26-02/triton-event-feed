/**
 * Build-time inlining of the app's stylesheet into index.html.
 *
 * A <link rel="stylesheet"> blocks the first paint until that second file has arrived:
 * a whole extra round trip on a slow phone network (Lighthouse's "Render-blocking
 * requests", about 700 ms with DevTools' throttling). The app's CSS is small (about
 * 15 KB, 4 KB gzipped), so this Vite plugin copies it into a <style> in the built
 * index.html instead, and drops the separate file from the build.
 *
 * All of it is inlined, rather than only the "critical" part a tool such as Beasties
 * would pick from the static HTML: most of this app's markup (cards, dialogs) is drawn
 * by JavaScript, so a static-HTML pick would leave it unstyled until the rest loaded.
 * A stylesheet over MAX_INLINE_STYLESHEET_BYTES keeps its <link>: inlining a large one
 * would delay the HTML more than the extra request costs.
 *
 * The plugin also turns off CSS code splitting (build.cssCodeSplit). With it on, Vite
 * lists the entry's stylesheet among the files each lazy chunk loads first, and its
 * loader adds a <link> for it when the chunk loads. Once that file is inlined and
 * deleted, opening a lazy view (e.g. an event's details) requested a file that no
 * longer exists, and the browser refused the server's JSON 404 as a stylesheet. With
 * code splitting off, all CSS (styles.css and the CSS imported by JavaScript, such as
 * Leaflet.markercluster's) becomes one stylesheet of the page, and no chunk names it.
 * @module inlineStylesheetBuild
 */

/** Largest stylesheet (in bytes, before gzip) copied into the page. */
export const MAX_INLINE_STYLESHEET_BYTES = 50_000;

/** Matches one <link ...> tag of the built index.html. */
const LINK_TAG = /<link\b[^>]*>/gi;

/**
 * Matches one name="value" attribute inside a tag. The lookbehind starts a match only
 * at the first letter of a name, so a long name is not rescanned from each of its
 * letters (linear, not quadratic, time).
 */
const TAG_ATTRIBUTE = /(?<![a-z-])([a-z-]+)\s*=\s*"([^"]*)"/gi;

/** CSS containing this would end the <style> element early, so it is not inlined. */
const STYLE_END_TAG = /<\/style/i;

/**
 * Read the name="value" attributes of one HTML tag.
 * @param {string} tag - e.g. '<link rel="stylesheet" crossorigin href="/assets/a.css">'
 * @returns {Record<string, string>} - lowercase attribute names → values
 */
export function readTagAttributes(tag) {
  const attributes = {};
  for (const [, name, value] of tag.matchAll(TAG_ATTRIBUTE))
    attributes[name.toLowerCase()] = value;
  return attributes;
}

/**
 * The bundle file a stylesheet <link> points at, if it is one of this build's files.
 * @param {string} tag - one <link> tag
 * @param {string} base - Vite's public base path, e.g. "/"
 * @returns {string|null} - the file name in the bundle, e.g. "assets/index-a1b2.css"
 */
export function linkedStylesheetFileName(tag, base) {
  const { rel, href } = readTagAttributes(tag);
  if (rel?.toLowerCase() !== "stylesheet" || !href?.startsWith(base))
    return null;
  return href.slice(base.length) || null;
}

/**
 * Check that a stylesheet can safely be copied into a <style> element.
 * @param {unknown} css - the stylesheet's text
 * @returns {boolean} - true when it is text, small enough, and cannot end the element
 */
export function canInlineStylesheet(css) {
  return (
    typeof css === "string" &&
    new TextEncoder().encode(css).length <= MAX_INLINE_STYLESHEET_BYTES &&
    !STYLE_END_TAG.test(css)
  );
}

/**
 * The text of a CSS file of the bundle.
 * @param {Record<string, any>} bundle - Rollup's output bundle
 * @param {string} fileName - e.g. "assets/index-a1b2.css"
 * @returns {string|null} - its CSS, or null when it is not a CSS asset of the bundle
 */
function bundledCss(bundle, fileName) {
  const output = bundle?.[fileName];
  if (output?.type !== "asset" || !fileName.endsWith(".css")) return null;
  const { source } = output;
  return typeof source === "string" ? source : new TextDecoder().decode(source);
}

/**
 * Replace each of the build's stylesheet <link>s with a <style> holding its CSS.
 * @param {string} html - the built index.html
 * @param {Record<string, any>} bundle - Rollup's output bundle
 * @param {string} base - Vite's public base path, e.g. "/"
 * @returns {{html: string, inlinedFileNames: string[]}} - the new page, and the CSS
 *   files now inside it
 */
export function inlineStylesheets(html, bundle, base) {
  const inlinedFileNames = [];
  const newHtml = html.replace(LINK_TAG, (tag) => {
    const fileName = linkedStylesheetFileName(tag, base);
    const css = fileName ? bundledCss(bundle, fileName) : null;
    if (!canInlineStylesheet(css)) return tag;
    inlinedFileNames.push(fileName);
    return `<style>${css}</style>`;
  });
  return { html: newHtml, inlinedFileNames };
}

/**
 * Check whether any other file of the bundle names a file (e.g. a script that loads it).
 * @param {Record<string, any>} bundle - Rollup's output bundle
 * @param {string} fileName - the file to look for
 * @returns {boolean} - true when some chunk or text asset mentions its name
 */
export function isReferencedElsewhere(bundle, fileName) {
  const baseName = fileName.split("/").pop();
  return Object.entries(bundle).some(([otherName, output]) => {
    if (otherName === fileName || otherName.endsWith(".html")) return false;
    const text = output.type === "chunk" ? output.code : output.source;
    return typeof text === "string" && text.includes(baseName);
  });
}

/**
 * The build settings the inlining needs: one stylesheet for the whole app, so no lazy
 * chunk asks for the file once it is inlined and deleted (see the module comment).
 */
export const INLINE_STYLESHEET_BUILD_CONFIG = Object.freeze({
  build: Object.freeze({ cssCodeSplit: false }),
});

/**
 * Vite plugin that inlines the app's stylesheet into the built index.html (with CSS
 * code splitting off, see INLINE_STYLESHEET_BUILD_CONFIG). Only runs for `vite build`;
 * the dev server keeps the <link>.
 * @returns {import("vite").Plugin} - the plugin
 */
export function inlineStylesheetPlugin() {
  let base = "/";
  return {
    name: "triton-inline-stylesheet",
    apply: "build",
    config: () => INLINE_STYLESHEET_BUILD_CONFIG,
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      // After Vite has added the hashed <link> tags.
      order: "post",
      handler(html, context) {
        const { html: newHtml, inlinedFileNames } = inlineStylesheets(
          html,
          context.bundle,
          base,
        );
        for (const fileName of inlinedFileNames)
          if (!isReferencedElsewhere(context.bundle, fileName))
            delete context.bundle[fileName];
        return newHtml;
      },
    },
  };
}
