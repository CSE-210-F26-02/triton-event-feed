import { describe, expect, it, vi } from "vitest";
import {
  ICS_MIME_TYPE,
  buildIcs,
  canAddToCalendar,
  downloadIcsFile,
  escapeIcsText,
  eventLocationText,
  foldIcsLine,
  googleCalendarUrl,
  icsFilename,
  toIcsUtc,
} from "../src/events/calendarExport.js";

const PAGE_URL = "https://feed.example/#/event/did:plc:abc/3kabc";
const EXPORTED_AT = new Date("2026-11-30T12:00:00Z");

/**
 * A display event, with fields replaced by overrides.
 * @param {object} [overrides] - fields to replace
 * @returns {object} - the event
 */
const displayEvent = (overrides = {}) => ({
  uri: "at://did:plc:abc/app.communitymap.event/3kabc",
  name: "Taco Night",
  description: "Free tacos",
  startsAt: "2026-12-12T02:00:00.000Z",
  endsAt: "2026-12-12T04:00:00.000Z",
  location: {
    name: "Price Center",
    address: "9500 Gilman Dr",
    lat: "32.8797",
    lng: "-117.2362",
  },
  ...overrides,
});

/**
 * Undo RFC 5545 line folding (CRLF followed by one space joins two lines).
 * @param {string} ics - a folded file
 * @returns {string[]} - the unfolded content lines
 */
const unfoldedLines = (ics) =>
  ics.replaceAll("\r\n ", "").split("\r\n").filter(Boolean);

describe("toIcsUtc", () => {
  it("formats an instant as a UTC date-time", () => {
    expect(toIcsUtc("2026-12-12T02:00:00.000Z")).toBe("20261212T020000Z");
    expect(toIcsUtc("2026-12-11T18:00:00-08:00")).toBe("20261212T020000Z");
  });

  it.each([undefined, null, "", "not a date", 42])(
    "returns null for %s",
    (badValue) => {
      expect(toIcsUtc(badValue)).toBeNull();
    },
  );
});

describe("escapeIcsText", () => {
  it("escapes backslashes, semicolons, commas and newlines", () => {
    expect(escapeIcsText("a\\b;c,d\r\ne\nf")).toBe("a\\\\b\\;c\\,d\\ne\\nf");
  });

  it("turns a non-string into empty text", () => {
    expect(escapeIcsText(undefined)).toBe("");
    expect(escapeIcsText({ text: "x" })).toBe("");
  });
});

describe("foldIcsLine", () => {
  it("keeps a short line as is", () => {
    expect(foldIcsLine("SUMMARY:Taco Night")).toBe("SUMMARY:Taco Night");
  });

  it("folds long lines to at most 75 octets each, losslessly", () => {
    const line = `DESCRIPTION:${"x".repeat(200)}`;
    const physicalLines = foldIcsLine(line).split("\r\n");
    expect(physicalLines.length).toBeGreaterThan(1);
    for (const physicalLine of physicalLines)
      expect(new TextEncoder().encode(physicalLine).length).toBeLessThanOrEqual(
        75,
      );
    expect(physicalLines.slice(1).every((part) => part.startsWith(" "))).toBe(
      true,
    );
    expect(foldIcsLine(line).replaceAll("\r\n ", "")).toBe(line);
  });

  it("never splits a multi-byte character", () => {
    const line = `SUMMARY:${"🌮é".repeat(40)}`;
    const physicalLines = foldIcsLine(line).split("\r\n");
    for (const physicalLine of physicalLines) {
      expect(physicalLine).not.toContain("�");
      expect(new TextEncoder().encode(physicalLine).length).toBeLessThanOrEqual(
        75,
      );
    }
    expect(foldIcsLine(line).replaceAll("\r\n ", "")).toBe(line);
  });
});

describe("eventLocationText", () => {
  it("joins the place name and address, skipping blanks", () => {
    expect(eventLocationText(displayEvent())).toBe(
      "Price Center, 9500 Gilman Dr",
    );
    expect(
      eventLocationText(
        displayEvent({ location: { name: "  ", address: "X" } }),
      ),
    ).toBe("X");
    expect(eventLocationText({})).toBe("");
  });
});

describe("buildIcs", () => {
  it("writes one VEVENT with title, UTC times, place, description and link", () => {
    const ics = buildIcs(displayEvent(), {
      now: EXPORTED_AT,
      pageUrl: PAGE_URL,
    });
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/); // every line ends in CRLF
    const lines = unfoldedLines(ics);
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("PRODID:-//Triton Event Feed//Events//EN");
    expect(lines).toContain("BEGIN:VEVENT");
    expect(lines).toContain(
      "UID:at---did-plc-abc-app.communitymap.event-3kabc@triton-event-feed",
    );
    expect(lines).toContain("DTSTAMP:20261130T120000Z");
    expect(lines).toContain("DTSTART:20261212T020000Z");
    expect(lines).toContain("DTEND:20261212T040000Z");
    expect(lines).toContain("SUMMARY:Taco Night");
    expect(lines).toContain("LOCATION:Price Center\\, 9500 Gilman Dr");
    expect(lines).toContain(`DESCRIPTION:Free tacos\\n\\n${PAGE_URL}`);
    expect(lines).toContain(`URL:${PAGE_URL}`);
    expect(lines.at(-1)).toBe("END:VCALENDAR");
  });

  it("escapes text so a crafted name cannot add calendar properties", () => {
    const ics = buildIcs(
      displayEvent({ name: "Party\nATTENDEE:mailto:x@example.com;x,y" }),
      { now: EXPORTED_AT },
    );
    const lines = unfoldedLines(ics);
    expect(lines.some((line) => line.startsWith("ATTENDEE"))).toBe(false);
    expect(lines).toContain(
      "SUMMARY:Party\\nATTENDEE:mailto:x@example.com\\;x\\,y",
    );
  });

  it("leaves out an empty place, description and link", () => {
    const ics = buildIcs(
      displayEvent({ description: "", location: { lat: "1", lng: "2" } }),
      { now: EXPORTED_AT },
    );
    expect(ics).not.toContain("LOCATION:");
    expect(ics).not.toContain("DESCRIPTION:");
    expect(ics).not.toContain("URL:");
  });

  it("drops a page link that is not http(s)", () => {
    const ics = buildIcs(displayEvent(), {
      now: EXPORTED_AT,
      pageUrl: "javascript:alert(1)",
    });
    expect(ics).not.toContain("javascript");
  });

  it("refuses an event without valid times", () => {
    expect(() => buildIcs(displayEvent({ startsAt: null }))).toThrow(TypeError);
    expect(() => buildIcs(displayEvent({ endsAt: "soon" }))).toThrow(TypeError);
  });
});

describe("icsFilename", () => {
  it.each([
    ["Taco Night!", "taco-night.ics"],
    ["  ¿Qué? ", "qu.ics"],
    ["", "event.ics"],
    [undefined, "event.ics"],
    ["!!!", "event.ics"],
  ])("names %j as %s", (name, expectedFilename) => {
    expect(icsFilename({ name })).toBe(expectedFilename);
  });

  it("caps the name's length without a trailing dash", () => {
    const filename = icsFilename({ name: `${"a".repeat(59)} b` });
    expect(filename).toBe(`${"a".repeat(59)}.ics`);
  });
});

describe("googleCalendarUrl", () => {
  it("pre-fills the title, dates, place and details", () => {
    const url = new URL(
      googleCalendarUrl(displayEvent(), { pageUrl: PAGE_URL }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://calendar.google.com/calendar/render",
    );
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.searchParams.get("text")).toBe("Taco Night");
    expect(url.searchParams.get("dates")).toBe(
      "20261212T020000Z/20261212T040000Z",
    );
    expect(url.searchParams.get("location")).toBe(
      "Price Center, 9500 Gilman Dr",
    );
    expect(url.searchParams.get("details")).toBe(`Free tacos\n\n${PAGE_URL}`);
  });

  it("returns null for an event without valid times", () => {
    expect(googleCalendarUrl(displayEvent({ endsAt: "" }))).toBeNull();
  });
});

describe("canAddToCalendar", () => {
  it("allows upcoming events with valid times only", () => {
    expect(canAddToCalendar(displayEvent(), false)).toBe(true);
    expect(canAddToCalendar(displayEvent(), true)).toBe(false);
    expect(canAddToCalendar(displayEvent({ startsAt: null }), false)).toBe(
      false,
    );
  });
});

describe("downloadIcsFile", () => {
  it("saves the file through a temporary link, then releases it", async () => {
    const urlApi = {
      createObjectURL: vi.fn(() => "blob:calendar"),
      revokeObjectURL: vi.fn(),
    };
    const schedule = vi.fn();
    const clickedLinks = [];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      // A function, not an arrow: it stands in for a method, so `this` is the link.
      // eslint-disable-next-line no-restricted-syntax
      .mockImplementation(function recordClick() {
        clickedLinks.push({ href: this.href, download: this.download });
      });

    const filename = downloadIcsFile(displayEvent(), {
      pageUrl: PAGE_URL,
      now: EXPORTED_AT,
      urlApi,
      schedule,
    });

    expect(filename).toBe("taco-night.ics");
    expect(clickedLinks).toEqual([
      { href: "blob:calendar", download: "taco-night.ics" },
    ]);
    expect(document.querySelector("a[download]")).toBeNull();
    const [blob] = urlApi.createObjectURL.mock.calls[0];
    expect(blob.type).toBe(ICS_MIME_TYPE);
    expect(await blob.text()).toContain("SUMMARY:Taco Night");
    expect(urlApi.revokeObjectURL).not.toHaveBeenCalled();
    const [revokeLater] = schedule.mock.calls[0];
    revokeLater();
    expect(urlApi.revokeObjectURL).toHaveBeenCalledWith("blob:calendar");
    clickSpy.mockRestore();
  });

  it("downloads nothing for an event without valid times", () => {
    const urlApi = { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() };
    expect(() =>
      downloadIcsFile(displayEvent({ startsAt: "" }), { urlApi }),
    ).toThrow(TypeError);
    expect(urlApi.createObjectURL).not.toHaveBeenCalled();
  });
});
