import { beforeEach, describe, expect, it, vi } from "vitest";
import { configOrReport } from "../src/startupProblems.js";

describe("configOrReport", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div id="list" aria-busy="true"></div>`;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns a valid config untouched", () => {
    const config = { apiBaseUrl: "/api" };
    expect(configOrReport(() => config)).toBe(config);
    expect(document.querySelector("#list").children).toHaveLength(0);
  });

  it("lists every problem in place of the event list", () => {
    const read = () => {
      throw Object.assign(new Error("invalid"), {
        problems: ["VITE_A is missing", "VITE_B is not a URL"],
      });
    };
    expect(configOrReport(read)).toBeNull();
    const list = document.querySelector("#list");
    expect(
      [...list.querySelectorAll("li")].map((item) => item.textContent),
    ).toEqual(["VITE_A is missing", "VITE_B is not a URL"]);
    expect(list.getAttribute("aria-busy")).toBe("false");
  });

  it("shows the error message when there is no problem list", () => {
    expect(
      configOrReport(() => {
        throw new Error("plain failure");
      }),
    ).toBeNull();
    expect(document.querySelector("#list li").textContent).toBe(
      "plain failure",
    );
  });
});
