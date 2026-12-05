/**
 * The list view's day headings: events grouped by Pacific calendar day, each group
 * labelled the way people say it ("Today", "Tomorrow", "Friday", "Fri, Nov 20").
 * Separate from events/eventDays.js, which decides which days an event covers and
 * which events a date filter keeps; this module only arranges the events to show.
 * @module events/eventDayGroups
 */
import { eventDayKey } from "./eventDays.js";
import { EVENT_DISPLAY_TIME_ZONE } from "./eventTimeZones.js";

/** Milliseconds in one calendar day (no daylight saving shift between UTC midnights). */
const MILLISECONDS_PER_DAY = 86_400_000;

/** Days ahead that are still named by their weekday alone ("Friday"). */
const DAYS_NAMED_BY_WEEKDAY = 7;

/**
 * Human label for a day relative to `now`: Today, Tomorrow, weekday (within a week), or date.
 * Days are counted on the Pacific calendar.
 * @param {Date} day - any moment of the day to label
 * @param {Date} now - the current time
 * @param {string} [locale] - the locale for weekday and month names
 * @returns {string} - e.g. "Today", "Friday" or "Fri, Nov 20"
 */
export function dayLabel(day, now, locale) {
  const dayDifference =
    (Date.parse(eventDayKey(day)) - Date.parse(eventDayKey(now))) /
    MILLISECONDS_PER_DAY;
  if (dayDifference <= 0) return "Today";
  if (dayDifference === 1) return "Tomorrow";
  if (dayDifference < DAYS_NAMED_BY_WEEKDAY)
    return new Intl.DateTimeFormat(locale, {
      weekday: "long",
      timeZone: EVENT_DISPLAY_TIME_ZONE,
    }).format(day);
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: EVENT_DISPLAY_TIME_ZONE,
  }).format(day);
}

/**
 * Order two day groups chronologically by their day keys.
 * @param {{key: string}} firstGroup - one group
 * @param {{key: string}} secondGroup - another group
 * @returns {number} - negative, zero or positive, as required by Array#sort
 */
const compareGroupDays = (firstGroup, secondGroup) =>
  firstGroup.key < secondGroup.key
    ? -1
    : firstGroup.key > secondGroup.key
      ? 1
      : 0;

/**
 * Group events by Pacific day. Events already in progress are grouped under today.
 * Groups are chronological; order within a group is preserved (e.g. distance order).
 * @param {object[]} events - the events to show, in display order
 * @param {{now?: Date, locale?: string}} [options] - the current time and the locale
 *   for the labels
 * @returns {{key: string, label: string, events: object[]}[]} - one group per day
 */
export function groupByDay(events, { now = new Date(), locale } = {}) {
  const groups = new Map();
  for (const event of events) {
    const start = new Date(event.startsAt);
    const day = start < now ? now : start;
    const key = eventDayKey(day);
    if (!groups.has(key))
      groups.set(key, { key, label: dayLabel(day, now, locale), events: [] });
    groups.get(key).events.push(event);
  }
  return [...groups.values()].sort(compareGroupDays);
}
