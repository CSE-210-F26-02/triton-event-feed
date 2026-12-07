/**
 * The installed app's icons (#30): public/manifest.webmanifest and the icon links in
 * index.html must name PNG files that exist, at the sizes they claim. Browsers that
 * find a broken or missing icon do not say so: the home screen just shows a letter or a
 * screenshot, so these checks read each file's real pixel size.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The frontend folder; public/ holds the files served at the site root. */
const FRONTEND_DIRECTORY = resolve(import.meta.dirname, "..");
const PUBLIC_DIRECTORY = resolve(FRONTEND_DIRECTORY, "public");

/** The first 8 bytes of every PNG file. */
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
/** Where a PNG's IHDR chunk stores its width and height (big-endian 32-bit). */
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;

/** Chrome's install prompt and Android's launcher expect these "any" icon sizes. */
const REQUIRED_ANY_ICON_SIZES = ["192x192", "512x512"];
/** Android crops maskable icons to its own shape; it asks for at least this size. */
const MASKABLE_ICON_SIZE = "512x512";
/** The size iOS uses for a home-screen icon on current iPhones. */
const APPLE_TOUCH_ICON_SIZE = "180x180";

/**
 * Read a file in public/ the way the server would serve it at a root URL.
 * @param {string} iconUrl - the URL the manifest or page uses, e.g. "./icon-192.png"
 * @returns {Buffer} - the file's bytes
 */
const readPublicFile = (iconUrl) =>
  readFileSync(resolve(PUBLIC_DIRECTORY, iconUrl.replace(/^\.?\//, "")));

/**
 * The pixel size of a PNG, read from its header.
 * @param {Buffer} fileBytes - the file's bytes
 * @returns {string} - e.g. "192x192", in the manifest's `sizes` format
 * @throws {TypeError} when the bytes are not a PNG
 */
function pngSize(fileBytes) {
  if (!fileBytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE))
    throw new TypeError("not a PNG file");
  const width = fileBytes.readUInt32BE(PNG_WIDTH_OFFSET);
  const height = fileBytes.readUInt32BE(PNG_HEIGHT_OFFSET);
  return `${width}x${height}`;
}

/** The parsed web app manifest. */
const manifest = JSON.parse(
  readFileSync(resolve(PUBLIC_DIRECTORY, "manifest.webmanifest"), "utf8"),
);

/** The page's markup, parsed, to read its <link> icons. */
const pageDocument = new DOMParser().parseFromString(
  readFileSync(resolve(FRONTEND_DIRECTORY, "index.html"), "utf8"),
  "text/html",
);

/**
 * The manifest's icons with a given purpose.
 * @param {string} purpose - "any" or "maskable"
 * @returns {object[]} - the matching icon entries
 */
const manifestIconsFor = (purpose) =>
  manifest.icons.filter((icon) => icon.purpose.split(" ").includes(purpose));

describe("pngSize", () => {
  it("refuses a file that is not a PNG", () => {
    expect(() => pngSize(Buffer.from("<svg/>"))).toThrow(TypeError);
  });
});

describe("manifest icons", () => {
  it.each(manifest.icons.map((icon) => [icon.src, icon]))(
    "%s is a PNG of the size the manifest claims",
    (_src, icon) => {
      expect(icon.type).toBe("image/png");
      expect(pngSize(readPublicFile(icon.src))).toBe(icon.sizes);
    },
  );

  it("has the plain icon sizes Chrome and Android install with", () => {
    const anySizes = manifestIconsFor("any").map((icon) => icon.sizes);
    for (const size of REQUIRED_ANY_ICON_SIZES)
      expect(anySizes).toContain(size);
  });

  it("has a separate maskable icon, so the plain ones are never cropped", () => {
    const maskableIcons = manifestIconsFor("maskable");
    expect(maskableIcons.map((icon) => icon.sizes)).toContain(
      MASKABLE_ICON_SIZE,
    );
    for (const icon of maskableIcons) expect(icon.purpose).toBe("maskable");
  });
});

describe("page icon links", () => {
  it("has a favicon that is a PNG of the size it claims", () => {
    const favicon = pageDocument.querySelector('link[rel="icon"]');
    expect(favicon.getAttribute("type")).toBe("image/png");
    expect(pngSize(readPublicFile(favicon.getAttribute("href")))).toBe(
      favicon.getAttribute("sizes"),
    );
  });

  it("has an Apple touch icon for iPhone home screens", () => {
    const appleTouchIcon = pageDocument.querySelector(
      'link[rel="apple-touch-icon"]',
    );
    expect(pngSize(readPublicFile(appleTouchIcon.getAttribute("href")))).toBe(
      APPLE_TOUCH_ICON_SIZE,
    );
  });
});
