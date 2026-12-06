import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CSP_ENV_KEYS,
  apiOriginSource,
  buildContentSecurityPolicy,
  contentSecurityPolicyPlugin,
  exactFileSource,
  inlineStyleHashSources,
  insertPolicyMeta,
  leafletImagesSource,
  tileServerSource,
} from "../build/contentSecurityPolicyBuild.js";

const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
const ENV = {
  [CSP_ENV_KEYS.leafletScript]: LEAFLET_JS,
  [CSP_ENV_KEYS.leafletStylesheet]: LEAFLET_CSS,
  [CSP_ENV_KEYS.tileUrl]: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  [CSP_ENV_KEYS.apiBaseUrl]: "",
};
const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Community Map</title>
    <style>:root{--bg:#fff}</style>
  </head>
  <body></body>
</html>`;

/**
 * Split a policy into its directives.
 * @param {string} policy - e.g. "default-src 'self'; img-src 'self' https://x"
 * @returns {Record<string, string[]>} - directive name -> sources
 */
function parsePolicy(policy) {
  return Object.fromEntries(
    policy.split("; ").map((directive) => {
      const [name, ...sources] = directive.split(" ");
      return [name, sources];
    }),
  );
}

describe("CSP sources", () => {
  it("names exact files, without query or fragment", () => {
    expect(exactFileSource(`${LEAFLET_JS}?v=1#top`)).toBe(LEAFLET_JS);
    for (const bad of [undefined, "", "/leaflet.js", "javascript:alert(1)"])
      expect(exactFileSource(bad)).toBeNull();
  });

  it("finds Leaflet's image folder next to its stylesheet", () => {
    expect(leafletImagesSource(LEAFLET_CSS)).toBe(
      "https://unpkg.com/leaflet@1.9.4/dist/images/",
    );
    expect(leafletImagesSource("nope")).toBeNull();
  });

  it("names the tile server, with a wildcard for a {s} subdomain", () => {
    expect(tileServerSource(ENV[CSP_ENV_KEYS.tileUrl])).toBe(
      "https://tile.openstreetmap.org",
    );
    expect(tileServerSource("https://tiles.test:8443/{z}/{x}/{y}.png")).toBe(
      "https://tiles.test:8443",
    );
    expect(
      tileServerSource("https://{s}.tile.example.org/{z}/{x}/{y}.png"),
    ).toBe("https://*.tile.example.org");
    for (const bad of [
      undefined,
      "tiles.test/{z}/{x}/{y}.png",
      "javascript:{z}",
      "https://tile.{s}.org/{z}.png",
      "https://{s}/{z}.png",
    ])
      expect(tileServerSource(bad), String(bad)).toBeNull();
  });

  it("allows another API origin only when the API is on another site", () => {
    expect(apiOriginSource("http://127.0.0.1:8000/")).toBe(
      "http://127.0.0.1:8000",
    );
    for (const sameSite of ["", "/backend", undefined])
      expect(apiOriginSource(sameSite)).toBeNull();
  });

  it("hashes each inline <style> exactly as written", () => {
    const expected = createHash("sha256")
      .update(":root{--bg:#fff}")
      .digest("base64");
    expect(inlineStyleHashSources(PAGE)).toEqual([`'sha256-${expected}'`]);
    expect(inlineStyleHashSources("<html></html>")).toEqual([]);
  });
});

describe("buildContentSecurityPolicy", () => {
  const policy = parsePolicy(
    buildContentSecurityPolicy({
      env: ENV,
      inlineStyleHashes: ["'sha256-abc='"],
    }),
  );

  it("allows scripts only from this site and the exact Leaflet file", () => {
    expect(policy["script-src"]).toEqual(["'self'", LEAFLET_JS]);
    expect(policy["script-src"]).not.toContain("'unsafe-inline'");
    expect(policy["script-src"]).not.toContain("'unsafe-eval'");
  });

  it("allows the inline stylesheet only by its hash", () => {
    expect(policy["style-src"]).toEqual([
      "'self'",
      LEAFLET_CSS,
      "'sha256-abc='",
    ]);
  });

  it("allows map images, avatars and the connections login needs, and nothing else", () => {
    expect(policy["img-src"]).toEqual([
      "'self'",
      "data:", // Leaflet's empty tile image
      "https:", // the user's avatar, on their own PDS
      "https://unpkg.com/leaflet@1.9.4/dist/images/",
      "https://tile.openstreetmap.org",
    ]);
    expect(policy["connect-src"]).toEqual(["'self'", "https:"]);
    expect(policy["default-src"]).toEqual(["'self'"]);
    expect(policy["object-src"]).toEqual(["'none'"]);
    expect(policy["base-uri"]).toEqual(["'self'"]);
    expect(policy["form-action"]).toEqual(["'self'"]);
    expect(policy["worker-src"]).toEqual(["'self'"]);
  });

  it("adds an API on another site, and drops sources it cannot work out", () => {
    const withOtherApi = parsePolicy(
      buildContentSecurityPolicy({
        env: { [CSP_ENV_KEYS.apiBaseUrl]: "http://127.0.0.1:8000" },
        inlineStyleHashes: [],
      }),
    );
    expect(withOtherApi["connect-src"]).toContain("http://127.0.0.1:8000");
    expect(withOtherApi["script-src"]).toEqual(["'self'"]);
    expect(withOtherApi["img-src"]).toEqual(["'self'", "data:", "https:"]);
  });
});

describe("insertPolicyMeta", () => {
  it("puts the policy right after the charset, before what it governs", () => {
    const html = insertPolicyMeta(PAGE, "default-src 'self'");
    const metaAt = html.indexOf('http-equiv="Content-Security-Policy"');
    expect(metaAt).toBeGreaterThan(html.indexOf('<meta charset="utf-8" />'));
    expect(metaAt).toBeLessThan(html.indexOf("<style>"));
    expect(html).toContain(`content="default-src 'self'"`);
  });

  it("escapes the attribute, falls back to <head>, and refuses a page without one", () => {
    const html = insertPolicyMeta("<html><head></head></html>", 'a "b" & c');
    expect(html).toContain('content="a &quot;b&quot; &amp; c"');
    expect(html.indexOf("<meta")).toBeGreaterThan(html.indexOf("<head>"));
    expect(() => insertPolicyMeta("<html></html>", "x")).toThrow(/no <head>/);
  });
});

describe("contentSecurityPolicyPlugin", () => {
  it("runs last on built pages and writes a policy that allows their inline style", () => {
    const plugin = contentSecurityPolicyPlugin();
    expect(plugin.apply).toBe("build");
    expect(plugin.transformIndexHtml.order).toBe("post");
    plugin.configResolved({ env: ENV });
    const html = plugin.transformIndexHtml.handler(PAGE);
    const [styleHash] = inlineStyleHashSources(PAGE);
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain(styleHash);
  });
});
