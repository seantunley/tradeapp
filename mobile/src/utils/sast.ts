/** Every time a person reads is SAST (owner, 8 December 2026, #671), whatever the phone's or browser's own time zone.
 *  Times are stored and sent in UTC; only what is shown, and the calendar days and months people filter by, are SAST.
 *  South Africa has no daylight saving: UTC+2 always, so the arithmetic here is exact. Nothing global is changed
 *  (#672 review): display code calls these explicitly.
 *
 *  - parseTime: a stored time as a Date. ISO text with no zone is UTC, as the server means it (JS alone would read it
 *    as the device's local time). Anything that isn't a valid time is null.
 *  - sastLocaleString / sastLocaleDateString / sastLocaleTimeString: Date#toLocale*String always in SAST (a caller's
 *    own timeZone is overridden: the rule has no exceptions). A runtime that can't format the zone formats the SAST
 *    wall clock as UTC instead: deterministic, never the device's zone.
 *  - sastParts / sastDate / sastDay / sastMonth / sastMonthStart / sastStartOfDay / sastDayStart: for display code
 *    that builds its own text, and calendar filters. */

export const SAST_ZONE = "Africa/Johannesburg";
const OFFSET_MS = 2 * 3_600_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

const valid = (d: Date) => !Number.isNaN(d.getTime());

/** A stored time as a Date, or null when it isn't one. ISO text without a zone is UTC. */
export function parseTime(v: unknown): Date | null {
  let d: Date | null = null;
  if (v instanceof Date) d = v;
  else if (typeof v === "number" && Number.isFinite(v)) d = new Date(v); // out of Date's range: invalid, below
  else if (typeof v === "string" && v.trim()) {
    const s = v.trim();
    d = new Date(DATE_ONLY.test(s) || HAS_ZONE.test(s) ? s : `${s}Z`);
  }
  return d && valid(d) ? d : null;
}

type LocaleFn = "toLocaleString" | "toLocaleDateString" | "toLocaleTimeString";
let zoneSupported: boolean | null = null;

function inSast(fn: LocaleFn, d: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions): string {
  if (!valid(d)) return d[fn](locales); // "Invalid Date", as before
  if (zoneSupported === null) {
    try { new Date(0).toLocaleString("en-ZA", { timeZone: SAST_ZONE }); zoneSupported = true; } catch { zoneSupported = false; }
  }
  return zoneSupported
    ? d[fn](locales, { ...(options ?? {}), timeZone: SAST_ZONE })
    : new Date(d.getTime() + OFFSET_MS)[fn](locales, { ...(options ?? {}), timeZone: "UTC" }); // UTC always exists
}

/** Date#toLocaleString in SAST. */
export const sastLocaleString = (d: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
  inSast("toLocaleString", d, locales, options);
/** Date#toLocaleDateString in SAST. */
export const sastLocaleDateString = (d: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
  inSast("toLocaleDateString", d, locales, options);
/** Date#toLocaleTimeString in SAST. */
export const sastLocaleTimeString = (d: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
  inSast("toLocaleTimeString", d, locales, options);

/** For tests: forget whether the runtime formats time zones. */
export const resetSastZoneCheck = () => { zoneSupported = null; };

/** A time's SAST calendar and clock (month 0-11, weekday 0 = Sunday), as Date's own getters would give in SAST. */
export function sastParts(d: Date) {
  const s = new Date(d.getTime() + OFFSET_MS); // its UTC fields are the SAST wall clock
  return {
    year: s.getUTCFullYear(), month: s.getUTCMonth(), day: s.getUTCDate(), weekday: s.getUTCDay(),
    hours: s.getUTCHours(), minutes: s.getUTCMinutes(), seconds: s.getUTCSeconds(),
  };
}

/** "2026-12-09": the SAST date of a time; "" for an invalid one (or one past Date's range once shifted). */
export function sastDate(d: Date): string {
  const s = new Date(d.getTime() + OFFSET_MS);
  return valid(s) ? s.toISOString().slice(0, 10) : "";
}

/** "2026-12-09" for a stored value: a time's SAST date; a plain date ("2026-12-09") as it is; "" when neither. */
export function sastDay(v: unknown): string {
  if (typeof v === "string" && DATE_ONLY.test(v.trim())) return v.trim();
  const d = parseTime(v);
  return d ? sastDate(d) : "";
}

/** A time's SAST month as a number (year * 12 + month 0-11), so month ranges are simple comparisons. */
export function sastMonth(d: Date): number {
  const { year, month } = sastParts(d);
  return year * 12 + month;
}

/** 00:00 SAST on the 1st of a month numbered as sastMonth numbers them. */
export function sastMonthStart(m: number): Date {
  return new Date(Date.UTC(Math.floor(m / 12), m % 12, 1) - OFFSET_MS);
}

/** 00:00 SAST on a calendar day (month 1-12; a day past the month's end rolls over, as Date.UTC does). */
export function sastDayStart(year: number, month1: number, day: number): Date {
  return new Date(Date.UTC(year, month1 - 1, day) - OFFSET_MS);
}

/** 00:00 SAST of the day this time falls on. */
export function sastStartOfDay(d: Date): Date {
  const { year, month, day } = sastParts(d);
  return sastDayStart(year, month + 1, day);
}
