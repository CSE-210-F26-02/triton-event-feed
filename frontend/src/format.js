/**
 * Display formatting shared by views (dates in the user's local time zone).
 * @module format
 */
import { coordsOf, dayKey } from "./filters.js";

/**
 * Format a start–end window, e.g. "3:00 PM – 5:00 PM" or with dates when multi-day.
 * @param {string} startsAt ISO
 * @param {string} endsAt ISO
 * @param {{locale?: string, timeZone?: string}} [opts]
 * @returns {string}
 */
export function formatTimeWindow(startsAt, endsAt, { locale, timeZone } = {}) {
  const s = new Date(startsAt);
  const e = new Date(endsAt);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const full = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const sameDay = timeZone
    ? sameDayInZone(s, e, timeZone)
    : dayKey(s) === dayKey(e);
  return sameDay
    ? `${time.format(s)} – ${time.format(e)}`
    : `${full.format(s)} – ${full.format(e)}`;
}

function sameDayInZone(a, b, timeZone) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return f.format(a) === f.format(b);
}

/**
 * Format a single timestamp (e.g. for announcements).
 * @param {string} iso @param {{locale?: string, timeZone?: string}} [opts]
 * @returns {string}
 */
export function formatDateTime(iso, { locale, timeZone } = {}) {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}

/**
 * OpenStreetMap link: exact pin when lat/lng exist, else an address search, else null.
 * @param {object} event
 * @returns {string|null}
 */
export function osmUrl(event) {
  const c = coordsOf(event);
  if (c)
    return `https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lng}#map=18/${c.lat}/${c.lng}`;
  const addr = event?.location?.address;
  return addr
    ? `https://www.openstreetmap.org/search?query=${encodeURIComponent(addr)}`
    : null;
}

/**
 * Primary status badge text for EventView.status, or null for "upcoming".
 * @param {string} status
 * @returns {string|null}
 */
export function statusLabel(status) {
  return (
    { live: "Happening now", ending_soon: "Ending soon", ended: "Ended" }[
      status
    ] ?? null
  );
}

/**
 * Format a distance for display.
 * @param {number|null|undefined} km
 * @returns {string|null}
 */
export function formatDistance(km) {
  if (km == null) return null;
  return km < 1
    ? `${Math.round(km * 1000)} m away`
    : `${km.toFixed(1)} km away`;
}

/**
 * Status badge descriptors for EventView.status.
 * @param {string} status
 * @returns {{label: string, mod: string}[]}
 */
export function statusBadges(status) {
  if (status === "live") return [{ label: "Happening now", mod: "live" }];
  if (status === "ending_soon") {
    return [
      { label: "Happening now", mod: "live" },
      { label: "Ending soon", mod: "ending_soon" },
    ];
  }
  if (status === "ended") return [{ label: "Ended", mod: "ended" }];
  return [];
}

/**
 * Build a shareable URL back to this event's detail view.
 * @param {{uri?: string}} event
 * @param {string} [origin]
 * @returns {string|null}
 */
export function eventPageUrl(
  event,
  origin = globalThis.window?.location?.origin ?? "",
) {
  if (!event?.uri || !origin || origin === "null") return null;
  return `${origin.replace(/\/$/, "")}/?event=${encodeURIComponent(event.uri)}`;
}

/**
 * Format an ISO timestamp as UTC iCalendar date-time: YYYYMMDDTHHMMSSZ.
 * @param {string} iso
 * @returns {string}
 */
export function toIcsUtc(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  );
}

function escapeIcs(text) {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function locationText(event) {
  return [event?.location?.name, event?.location?.address]
    .filter(Boolean)
    .join(", ");
}

/**
 * Generate an RFC 5545 .ics calendar file string for one event (UTC times).
 * @param {object} event
 * @param {{now?: Date, origin?: string}} [opts]
 * @returns {string}
 */
export function buildIcs(event, { now = new Date(), origin } = {}) {
  const pageUrl = eventPageUrl(event, origin);
  const loc = locationText(event);
  const descParts = [event.description, pageUrl].filter(Boolean);
  const uid = `${(event.uri || event.name || "event").replace(/[^A-Za-z0-9@._-]/g, "-")}@communitymap`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Community Map//UCSD Events//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(now.toISOString())}`,
    `DTSTART:${toIcsUtc(event.startsAt)}`,
    `DTEND:${toIcsUtc(event.endsAt)}`,
    `SUMMARY:${escapeIcs(event.name)}`,
  ];
  if (loc) lines.push(`LOCATION:${escapeIcs(loc)}`);
  if (descParts.length)
    lines.push(`DESCRIPTION:${escapeIcs(descParts.join("\n\n"))}`);
  if (pageUrl) lines.push(`URL:${pageUrl}`);
  lines.push("END:VEVENT", "END:VCALENDAR", "");
  return lines.join("\r\n");
}

/**
 * Safe .ics filename derived from the event title.
 * @param {{name?: string}} event
 * @returns {string}
 */
export function icsFilename(event) {
  const slug = String(event?.name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${slug || "event"}.ics`;
}

/**
 * Pre-filled Google Calendar event creation URL.
 * @param {object} event
 * @param {{origin?: string}} [opts]
 * @returns {string}
 */
export function googleCalendarUrl(event, { origin } = {}) {
  const pageUrl = eventPageUrl(event, origin);
  const details = [event.description, pageUrl].filter(Boolean).join("\n\n");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.name || "",
    dates: `${toIcsUtc(event.startsAt)}/${toIcsUtc(event.endsAt)}`,
  });
  if (details) params.set("details", details);
  const loc = locationText(event);
  if (loc) params.set("location", loc);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * External map app URLs and formatted coordinates for an event.
 * Uses universal links so mobile OSes open native map apps when installed.
 * @param {object} event
 * @returns {{googleMaps: string|null, appleMaps: string|null, osm: string|null, coordsText: string|null}}
 */
export function directionLinks(event) {
  const c = coordsOf(event);
  const loc = locationText(event);
  if (c) {
    const pair = `${c.lat},${c.lng}`;
    const label = event?.location?.name || pair;
    return {
      googleMaps: `https://www.google.com/maps/search/?api=1&query=${pair}`,
      appleMaps: `https://maps.apple.com/?ll=${pair}&q=${encodeURIComponent(label)}`,
      osm: osmUrl(event),
      coordsText: `${c.lat}, ${c.lng}`,
    };
  }
  if (!loc) {
    return { googleMaps: null, appleMaps: null, osm: null, coordsText: null };
  }
  const q = encodeURIComponent(loc);
  return {
    googleMaps: `https://www.google.com/maps/search/?api=1&query=${q}`,
    appleMaps: `https://maps.apple.com/?q=${q}`,
    osm: osmUrl(event),
    coordsText: null,
  };
}
