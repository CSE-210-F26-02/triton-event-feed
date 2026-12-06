/**
 * src/xrpc/xrpcRequests.js: the XRPC wire format shared by the login methods (the refused-call
 * error, decoding a reply, sending an unauthenticated read). Fetch is a fake.
 */
import { describe, expect, it, vi } from "vitest";
import {
  XrpcError,
  asXrpcError,
  getXrpcJson,
  readXrpcResponse,
} from "../src/xrpc/xrpcRequests.js";
import { jsonResponse } from "./helpers.js";

const RESOLVE_URL =
  "https://resolver.test/xrpc/com.atproto.identity.resolveHandle?handle=alice.test";

describe("XrpcError", () => {
  it("keeps the status and error name, and prefers the server's message", () => {
    const error = new XrpcError(401, "ExpiredToken", "Token has expired");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("XrpcError");
    expect(error.status).toBe(401);
    expect(error.error).toBe("ExpiredToken");
    expect(error.message).toBe("Token has expired");
  });

  it("falls back to the error name, then to the status", () => {
    expect(new XrpcError(400, "InvalidRequest").message).toBe("InvalidRequest");
    expect(new XrpcError(502).message).toBe("XRPC 502");
  });
});

describe("asXrpcError", () => {
  it("turns a library's refused-call error into an XrpcError", () => {
    const libraryError = Object.assign(new Error("Invalid identifier"), {
      status: 401,
      error: "AuthenticationRequired",
    });
    const converted = asXrpcError(libraryError);
    expect(converted).toBeInstanceOf(XrpcError);
    expect(converted).toMatchObject({
      status: 401,
      error: "AuthenticationRequired",
      message: "Invalid identifier",
    });
  });

  it("returns XrpcErrors and other errors unchanged", () => {
    const xrpcError = new XrpcError(400, "InvalidRequest");
    const networkError = new TypeError("Failed to fetch");
    expect(asXrpcError(xrpcError)).toBe(xrpcError);
    expect(asXrpcError(networkError)).toBe(networkError);
    expect(asXrpcError(null)).toBeNull();
    expect(asXrpcError({ status: "401", error: "x" })).toEqual({
      status: "401",
      error: "x",
    });
  });
});

describe("readXrpcResponse", () => {
  it("decodes a JSON reply, and an empty one as {}", async () => {
    await expect(readXrpcResponse(jsonResponse({ did: "x" }))).resolves.toEqual(
      { did: "x" },
    );
    await expect(readXrpcResponse(jsonResponse(undefined))).resolves.toEqual(
      {},
    );
  });

  it("turns an error status into an XrpcError", async () => {
    await expect(
      readXrpcResponse(
        jsonResponse({ error: "RecordNotFound", message: "Gone" }, 400),
      ),
    ).rejects.toMatchObject({
      name: "XrpcError",
      status: 400,
      error: "RecordNotFound",
      message: "Gone",
    });
  });

  it("survives a body that cannot be read at all", async () => {
    const response = {
      ok: false,
      status: 502,
      text: async () => Promise.reject(new TypeError("network error")),
    };
    await expect(readXrpcResponse(response)).rejects.toMatchObject({
      status: 502,
      message: "XRPC 502",
    });
  });

  it("survives a body that is not JSON", async () => {
    const response = { ok: false, status: 500, text: async () => "<html>" };
    await expect(readXrpcResponse(response)).rejects.toMatchObject({
      status: 500,
      message: "XRPC 500",
    });
  });
});

describe("getXrpcJson", () => {
  it("sends an unauthenticated GET that asks for JSON", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ did: "did:plc:a" }));
    await expect(getXrpcJson(fetchMock, RESOLVE_URL)).resolves.toEqual({
      did: "did:plc:a",
    });
    expect(fetchMock).toHaveBeenCalledWith(RESOLVE_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
  });

  it("refuses to send without a fetch or a URL", async () => {
    await expect(getXrpcJson(null, RESOLVE_URL)).rejects.toThrow(TypeError);
    await expect(getXrpcJson(vi.fn(), "")).rejects.toThrow(TypeError);
  });

  it("surfaces a refused read as an XrpcError", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: "InvalidRequest" }, 400),
    );
    await expect(getXrpcJson(fetchMock, RESOLVE_URL)).rejects.toBeInstanceOf(
      XrpcError,
    );
  });
});
