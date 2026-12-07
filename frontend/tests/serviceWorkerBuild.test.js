import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEV_SERVER_VERSION,
  SERVICE_WORKER_FILE_NAME,
  buildVersion,
  compareByCodeUnits,
  devServiceWorkerMiddleware,
  devServiceWorkerPath,
  devShellUrls,
  injectIntoServiceWorker,
  listFiles,
  listTopLevelFiles,
  precacheUrls,
  replaceConstantDeclaration,
  serviceWorkerDevServerPlugin,
  serviceWorkerPlugin,
} from "../build/serviceWorkerBuild.js";
import {
  mapCachingSettings,
  tileUrlPatternSource,
} from "../build/serviceWorkerMapSettings.js";
import {
  STALE_RESPONSE_HEADER_NAME,
  STALE_RESPONSE_HEADER_VALUE,
} from "../src/serviceWorkerContract.js";

const SOURCE_SW_PATH = path.resolve(__dirname, "..", SERVICE_WORKER_FILE_NAME);

/** A minimal sw.js with the declarations the build replaces. */
const SAMPLE_SW = [
  'const VERSION = "dev";',
  'const SHELL = [\n  "./",\n  "./src/app.js",\n];',
  'const STALE_RESPONSE_HEADER_NAME = "x-old-name";',
  'const STALE_RESPONSE_HEADER_VALUE = "0";',
  'const MAP_TILE_URL_PATTERN = "old-pattern";',
  'const MAP_LIBRARY_URLS = [\n  "https://old.example/leaflet.js",\n];',
  "self.addEventListener('install', () => {});",
].join("\n");

/** The .env values the map caching settings are read from (see frontend/.env.example). */
const MAP_ENV = Object.freeze({
  VITE_MAP_TILE_URL: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  VITE_LEAFLET_JS_URL: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
  VITE_LEAFLET_CSS_URL: "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
});

/** A fresh, empty temporary folder. */
const makeTempDir = () => mkdtempSync(path.join(tmpdir(), "sw-build-"));

describe("compareByCodeUnits", () => {
  it("orders strings by code unit, as a plain sort() does", () => {
    const fileNames = ["b.js", "a.css", "B.js", "a.css.map", "_x.js", "a.css"];
    expect([...fileNames].sort(compareByCodeUnits)).toEqual(
      [...fileNames].sort(),
    );
  });

  it("returns negative, zero or positive", () => {
    expect(compareByCodeUnits("a", "b")).toBeLessThan(0);
    expect(compareByCodeUnits("b", "a")).toBeGreaterThan(0);
    expect(compareByCodeUnits("same", "same")).toBe(0);
    expect(compareByCodeUnits("", "a")).toBeLessThan(0);
  });

  it("puts upper case before lower case whatever the locale", () => {
    // localeCompare would put "a.js" first in most locales; the build must not
    // depend on the machine's locale.
    expect(["a.js", "Z.js"].sort(compareByCodeUnits)).toEqual(["Z.js", "a.js"]);
  });
});

describe("precacheUrls", () => {
  it("puts the page first and sorts the built files", () => {
    expect(
      precacheUrls(["assets/b.js", "icon.svg", "assets/a.css", "index.html"]),
    ).toEqual([
      "./",
      "./index.html",
      "./assets/a.css",
      "./assets/b.js",
      "./icon.svg",
    ]);
  });

  it("never precaches the worker itself or source maps", () => {
    expect(
      precacheUrls(["sw.js", "assets/app.js", "assets/app.js.map"]),
    ).toEqual(["./", "./index.html", "./assets/app.js"]);
  });

  it("normalises separators and leading ./ and drops duplicates", () => {
    expect(
      precacheUrls(["./assets/x.js", "assets\\x.js", "/assets/x.js", ""]),
    ).toEqual(["./", "./index.html", "./assets/x.js"]);
  });

  it("sorts upper-case file names before lower-case ones", () => {
    expect(precacheUrls(["assets/b.js", "assets/A.js"])).toEqual([
      "./",
      "./index.html",
      "./assets/A.js",
      "./assets/b.js",
    ]);
  });

  it("still lists the page for an empty build", () => {
    expect(precacheUrls([])).toEqual(["./", "./index.html"]);
  });

  it.each([null, "assets/a.js", [1, "a.js"]])("rejects %j", (bad) => {
    expect(() => precacheUrls(bad)).toThrow(TypeError);
  });
});

describe("buildVersion", () => {
  it("is stable for the same files in any order", () => {
    const first = buildVersion({ "a.js": "one", "b.css": "two" });
    const second = buildVersion({ "b.css": "two", "a.js": "one" });
    expect(first).toBe(second);
    expect(first).toMatch(/^build-[0-9a-f]{12}$/);
  });

  it("changes when any file's content or name changes", () => {
    const base = buildVersion({ "a.js": "one" });
    expect(buildVersion({ "a.js": "ONE" })).not.toBe(base);
    expect(buildVersion({ "b.js": "one" })).not.toBe(base);
  });

  it("accepts binary content", () => {
    expect(buildVersion({ "a.jpg": new Uint8Array([1, 2, 3]) })).toMatch(
      /^build-/,
    );
  });
});

describe("injectIntoServiceWorker", () => {
  it("replaces VERSION and SHELL and keeps the rest", () => {
    const output = injectIntoServiceWorker(SAMPLE_SW, {
      version: "build-abc",
      shell: ["./", "./assets/app-1.js"],
    });
    expect(output).toContain('const VERSION = "build-abc";');
    expect(output).toContain('"./assets/app-1.js"');
    expect(output).not.toContain("./src/app.js");
    expect(output).toContain("self.addEventListener('install'");
  });

  it("does not treat $ in values as a replacement pattern", () => {
    const output = injectIntoServiceWorker(SAMPLE_SW, {
      version: "build-$&",
      shell: ["./$1.js"],
    });
    expect(output).toContain('const VERSION = "build-$&";');
    expect(output).toContain('"./$1.js"');
  });

  it("fails loudly when sw.js no longer declares VERSION", () => {
    expect(() =>
      injectIntoServiceWorker("const SHELL = [];", { version: "x", shell: [] }),
    ).toThrow(/VERSION/);
  });

  it("fails loudly when sw.js no longer declares SHELL", () => {
    expect(() =>
      injectIntoServiceWorker('const VERSION = "v";', {
        version: "x",
        shell: [],
      }),
    ).toThrow(/SHELL/);
  });

  it("writes the stale header from src/serviceWorkerContract.js", () => {
    const output = injectIntoServiceWorker(SAMPLE_SW, {
      version: "v",
      shell: [],
    });
    expect(output).toContain(
      `const STALE_RESPONSE_HEADER_NAME = ${JSON.stringify(STALE_RESPONSE_HEADER_NAME)};`,
    );
    expect(output).toContain(
      `const STALE_RESPONSE_HEADER_VALUE = ${JSON.stringify(STALE_RESPONSE_HEADER_VALUE)};`,
    );
    expect(output).not.toContain("x-old-name");
  });

  it("fails loudly when sw.js no longer declares the stale header", () => {
    const withoutHeader = SAMPLE_SW.replace(
      /^const STALE_RESPONSE_HEADER_NAME.*$/m,
      "",
    );
    expect(() =>
      injectIntoServiceWorker(withoutHeader, { version: "v", shell: [] }),
    ).toThrow(/STALE_RESPONSE_HEADER_NAME/);
  });

  it("writes no map caching when no settings are given", () => {
    const output = injectIntoServiceWorker(SAMPLE_SW, {
      version: "v",
      shell: [],
    });
    expect(output).toContain('const MAP_TILE_URL_PATTERN = "";');
    expect(output).toContain("const MAP_LIBRARY_URLS = [];");
    expect(output).not.toContain("old.example");
  });

  it("writes the map caching settings (#30)", () => {
    const output = injectIntoServiceWorker(SAMPLE_SW, {
      version: "v",
      shell: [],
      mapCaching: mapCachingSettings(MAP_ENV),
    });
    expect(output).toContain(
      `const MAP_TILE_URL_PATTERN = ${JSON.stringify(tileUrlPatternSource(MAP_ENV.VITE_MAP_TILE_URL))};`,
    );
    expect(output).toContain(`"${MAP_ENV.VITE_LEAFLET_JS_URL}"`);
    expect(output).toContain(`"${MAP_ENV.VITE_LEAFLET_CSS_URL}"`);
  });

  it("fails loudly when sw.js no longer declares the map caching constants", () => {
    const withoutMapPattern = SAMPLE_SW.replace(
      /^const MAP_TILE_URL_PATTERN.*$/m,
      "",
    );
    expect(() =>
      injectIntoServiceWorker(withoutMapPattern, { version: "v", shell: [] }),
    ).toThrow(/MAP_TILE_URL_PATTERN/);
  });

  it("works on the real frontend/sw.js", () => {
    const source = readFileSync(SOURCE_SW_PATH, "utf8");
    const output = injectIntoServiceWorker(source, {
      version: "build-test",
      shell: ["./"],
    });
    expect(output).toContain('const VERSION = "build-test";');
    expect(output).toContain('const SHELL = [\n  "./"\n];');
  });
});

describe("listFiles", () => {
  it("lists nested files relative to the folder", () => {
    const folder = makeTempDir();
    mkdirSync(path.join(folder, "nested"));
    writeFileSync(path.join(folder, "icon.svg"), "<svg/>");
    writeFileSync(path.join(folder, "nested", "data.json"), "{}");
    expect(listFiles(folder).sort()).toEqual(["icon.svg", "nested/data.json"]);
  });

  it("returns [] for a missing folder", () => {
    expect(listFiles(path.join(makeTempDir(), "missing"))).toEqual([]);
  });
});

describe("serviceWorkerPlugin", () => {
  it("emits sw.js listing the bundle and public files", () => {
    const folder = makeTempDir();
    const publicDir = path.join(folder, "public");
    mkdirSync(publicDir);
    writeFileSync(path.join(publicDir, "manifest.webmanifest"), "{}");
    const sourcePath = path.join(folder, "sw.js");
    writeFileSync(sourcePath, SAMPLE_SW);

    const plugin = serviceWorkerPlugin({ sourcePath });
    plugin.configResolved({ publicDir, env: MAP_ENV });
    const emitted = [];
    plugin.generateBundle.call(
      { emitFile: (file) => emitted.push(file) },
      {},
      {
        "assets/app-1.js": { type: "chunk", code: "console.log(1)" },
        "index.html": { type: "asset", source: "<html></html>" },
      },
    );

    expect(plugin.apply).toBe("build");
    expect(emitted).toHaveLength(1);
    expect(emitted[0].fileName).toBe(SERVICE_WORKER_FILE_NAME);
    expect(emitted[0].source).toMatch(/const VERSION = "build-[0-9a-f]{12}";/);
    expect(emitted[0].source).toContain('"./assets/app-1.js"');
    expect(emitted[0].source).toContain('"./manifest.webmanifest"');
    expect(emitted[0].source).toContain(
      `const STALE_RESPONSE_HEADER_NAME = "${STALE_RESPONSE_HEADER_NAME}";`,
    );
    expect(emitted[0].source).toContain(`"${MAP_ENV.VITE_LEAFLET_JS_URL}"`);
  });
});

describe("replaceConstantDeclaration", () => {
  it("replaces only the named declaration", () => {
    const output = replaceConstantDeclaration(
      'const VERSION = "a";\nconst OTHER = "b";',
      "VERSION",
      "c",
    );
    expect(output).toBe('const VERSION = "c";\nconst OTHER = "b";');
  });

  it("refuses a name that is not an upper-case constant (no regex injection)", () => {
    expect(() => replaceConstantDeclaration("const A = 1;", ".*", 1)).toThrow(
      TypeError,
    );
    expect(() =>
      replaceConstantDeclaration("const A = 1;", "lowerCase", 1),
    ).toThrow(TypeError);
  });

  it("fails loudly when the constant is missing", () => {
    expect(() => replaceConstantDeclaration("", "VERSION", "v")).toThrow(
      /const VERSION/,
    );
  });
});

/**
 * A fake Vite root: a page, a stylesheet, sources (with a test), assets, a public
 * folder, and a folder that must never be listed.
 * @returns {{rootDir: string, publicDir: string}} - the root and its public folder
 */
function makeFakeViteRoot() {
  const rootDir = makeTempDir();
  const filesByPath = {
    "index.html": "<html></html>",
    "styles.css": "body{}",
    "vite.config.mjs": "export default {}",
    "src/main.js": "",
    "src/events/eventDays.js": "",
    "src/events/eventDays.test.js": "",
    "assets/logo.webp": "",
    "public/icon.svg": "<svg/>",
    "node_modules/library/index.js": "",
  };
  for (const [relativePath, content] of Object.entries(filesByPath)) {
    mkdirSync(path.dirname(path.join(rootDir, relativePath)), {
      recursive: true,
    });
    writeFileSync(path.join(rootDir, relativePath), content);
  }
  return { rootDir, publicDir: path.join(rootDir, "public") };
}

describe("devShellUrls", () => {
  it("lists the page, public files, root stylesheets, sources and assets", () => {
    expect(devShellUrls(makeFakeViteRoot())).toEqual([
      "./",
      "./index.html",
      "./assets/logo.webp",
      "./icon.svg",
      "./src/events/eventDays.js",
      "./src/main.js",
      "./styles.css",
    ]);
  });

  it("works without a public folder or source folders", () => {
    expect(devShellUrls({ rootDir: makeTempDir() })).toEqual([
      "./",
      "./index.html",
    ]);
  });

  it.each([undefined, "", 42])("rejects the root folder %s", (rootDir) => {
    expect(() => devShellUrls({ rootDir })).toThrow(TypeError);
  });
});

describe("listTopLevelFiles", () => {
  it("keeps matching files directly in the folder only", () => {
    const { rootDir } = makeFakeViteRoot();
    expect(listTopLevelFiles(rootDir, /\.css$/)).toEqual(["styles.css"]);
  });

  it("returns [] for a missing folder", () => {
    expect(listTopLevelFiles(path.join(makeTempDir(), "missing"), /x/)).toEqual(
      [],
    );
  });
});

describe("devServiceWorkerPath", () => {
  it.each([
    ["/", "/sw.js"],
    ["/app/", "/app/sw.js"],
    ["./", "/sw.js"],
    [undefined, "/sw.js"],
  ])("base %s serves the worker at %s", (basePath, expectedPath) => {
    expect(devServiceWorkerPath(basePath)).toBe(expectedPath);
  });
});

/**
 * A fake Connect response that records what the middleware sent.
 * @returns {{headers: Record<string, string>, body: string|null,
 *   setHeader: Function, end: Function}} - the response
 */
function fakeResponse() {
  const response = { headers: {}, body: null };
  response.setHeader = (name, value) => (response.headers[name] = value);
  response.end = (body) => (response.body = body);
  return response;
}

describe("devServiceWorkerMiddleware", () => {
  /**
   * The middleware over a fake root whose sw.js is the sample worker.
   * @param {string} [workerSource] - the sw.js to serve
   * @returns {Function} - the middleware
   */
  function middlewareFor(workerSource = SAMPLE_SW) {
    const folders = makeFakeViteRoot();
    const sourcePath = path.join(folders.rootDir, SERVICE_WORKER_FILE_NAME);
    writeFileSync(sourcePath, workerSource);
    return devServiceWorkerMiddleware({
      sourcePath,
      workerPath: "/sw.js",
      ...folders,
      mapCaching: mapCachingSettings(MAP_ENV),
    });
  }

  it("serves sw.js with the dev version, derived shell and stale header", () => {
    const response = fakeResponse();
    const next = vi.fn();
    middlewareFor()({ url: "/sw.js?update=1" }, response, next);
    expect(next).not.toHaveBeenCalled();
    expect(response.headers["Content-Type"]).toMatch(/javascript/);
    expect(response.body).toContain(`const VERSION = "${DEV_SERVER_VERSION}";`);
    expect(response.body).toContain('"./src/events/eventDays.js"');
    expect(response.body).not.toContain("eventDays.test.js");
    expect(response.body).toContain(`"${STALE_RESPONSE_HEADER_NAME}"`);
    expect(response.body).toContain(`"${MAP_ENV.VITE_LEAFLET_CSS_URL}"`);
  });

  it.each([["/src/main.js"], ["/sw.js.map"], [undefined]])(
    "passes %s on to the next middleware",
    (url) => {
      const response = fakeResponse();
      const next = vi.fn();
      middlewareFor()({ url }, response, next);
      expect(next).toHaveBeenCalledWith();
      expect(response.body).toBeNull();
    },
  );

  it("hands a broken sw.js to Vite's error handler", () => {
    const next = vi.fn();
    middlewareFor("// no declarations")(
      { url: "/sw.js" },
      fakeResponse(),
      next,
    );
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });
});

describe("serviceWorkerDevServerPlugin", () => {
  it("adds the middleware for the dev server only, at the configured base", () => {
    const folders = makeFakeViteRoot();
    const sourcePath = path.join(folders.rootDir, SERVICE_WORKER_FILE_NAME);
    writeFileSync(sourcePath, SAMPLE_SW);
    const plugin = serviceWorkerDevServerPlugin({ sourcePath });
    plugin.configResolved({
      base: "/app/",
      root: folders.rootDir,
      publicDir: folders.publicDir,
      env: MAP_ENV,
    });
    const middlewares = [];
    plugin.configureServer({
      middlewares: { use: (middleware) => middlewares.push(middleware) },
    });
    const response = fakeResponse();
    middlewares[0]({ url: "/app/sw.js" }, response, vi.fn());

    expect(plugin.apply).toBe("serve");
    expect(response.body).toContain('"./icon.svg"');
    expect(response.body).toContain(`"${MAP_ENV.VITE_LEAFLET_JS_URL}"`);
  });
});
