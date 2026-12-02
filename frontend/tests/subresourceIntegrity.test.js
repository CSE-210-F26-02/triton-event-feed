import { describe, expect, it } from "vitest";
import {
  INTEGRITY_CROSS_ORIGIN_MODE,
  isSubresourceIntegrity,
} from "../src/subresourceIntegrity.js";

/** The real hash of leaflet@1.9.4/dist/leaflet.js (see frontend/.env.example). */
const LEAFLET_JS_SHA384 =
  "sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH";

describe("isSubresourceIntegrity", () => {
  it("accepts SHA-256/384/512 hashes, alone or several", () => {
    for (const value of [
      LEAFLET_JS_SHA384,
      "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
      "sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg==",
      `  ${LEAFLET_JS_SHA384}  sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU= `,
    ])
      expect(isSubresourceIntegrity(value), value).toBe(true);
  });

  it("refuses anything else", () => {
    for (const value of [
      undefined,
      null,
      42,
      "",
      "   ",
      "cxOPjt7s7Iz04uaH",
      "md5-cxOPjt7s7Iz04uaH",
      "sha1-cxOPjt7s7Iz04uaH",
      "sha384-",
      "sha384-not base64!",
      `${LEAFLET_JS_SHA384} nope`,
    ])
      expect(isSubresourceIntegrity(value), String(value)).toBe(false);
  });

  it("fetches checked files anonymously (CORS, no cookies)", () => {
    expect(INTEGRITY_CROSS_ORIGIN_MODE).toBe("anonymous");
  });
});
