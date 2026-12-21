/** Every time a person reads is SAST (owner, 8 December 2026, #671), whatever the phone's or browser's own time zone.
 *  Times are stored and sent in UTC; only what is shown, and the calendar days and months people filter by, are SAST.
 *  South Africa has no daylight saving: UTC+2 always, so the arithmetic here is exact. Nothing global is changed
 *  (#672 review): display code calls these explicitly.
 *
 *  - parseTime: a stored time as a Date. ISO text with no zone is UTC, as the server means it (JS alone would read it
 *    as the device's local time). Anything that isn't a valid time is null.
 *  - sastLocaleString / sastLocaleDateString / sastLocaleTimeString: a stored time (ISO text, epoch ms or a Date,
 *    parsed by parseTime) formatted as Date#toLocale*String would, always in SAST (a caller's own timeZone is
 *    overridden: the rule has no exceptions); "" when it isn't a time. A runtime that can't format the zone formats
 *    the SAST wall clock as UTC instead: deterministic, never the device's zone.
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

// Cache formatters only, never dates or rendered user data. Date's three locale
// methods have different defaults. Leave implicit and unusual formats to Date.
const formats = new Map<string, Intl.DateTimeFormat>();
function explicitFormat(fn: LocaleFn, d: Date, locales: string | string[], options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify([fn, locales, options]);
  let formatter = formats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locales, { ...options, timeZone: SAST_ZONE });
    if (formats.size >= 64) formats.clear();
    formats.set(key, formatter);
  }
  return formatter.format(d);
}

function inSast(fn: LocaleFn, v: unknown, locales?: string | string[], options?: Intl.DateTimeFormatOptions): string {
  const d = parseTime(v); // a stored time: no zone means UTC (#672 re-review); a plain date is that day's 00:00 UTC
  if (!d) return ""; // not a time: nothing shown rather than "Invalid Date" or a raw value
  if (zoneSupported === null) {
    try { new Date(0).toLocaleString("en-ZA", { timeZone: SAST_ZONE }); zoneSupported = true; } catch { zoneSupported = false; }
  }
  if (zoneSupported && locales && options && typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") {
    const date = options.day || options.month || options.year || options.weekday;
    const time = options.hour || options.minute || options.second;
    if ((fn === "toLocaleString" && (date || time)) ||
        (fn === "toLocaleDateString" && date && !options.timeStyle) ||
        (fn === "toLocaleTimeString" && time && !options.dateStyle)) {
      return explicitFormat(fn, d, locales, options);
    }
  }
  if (zoneSupported) return d[fn](locales, { ...(options ?? {}), timeZone: SAST_ZONE });
  // No zone support: the SAST wall clock formatted as UTC (UTC always exists); a zone name asked for says SAST, not UTC.
  const { timeZoneName, ...rest } = options ?? {};
  const text = new Date(d.getTime() + OFFSET_MS)[fn](locales, { ...rest, timeZone: "UTC" });
  return timeZoneName ? `${text} SAST` : text;
}

type Stored = Date | string | number | null | undefined;

/** Date#toLocaleString in SAST, for a stored time (ISO text, epoch ms or a Date). */
export const sastLocaleString = (v: Stored, locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
  inSast("toLocaleString", v, locales, options);
/** Date#toLocaleDateString in SAST, for a stored time. */
export const sastLocaleDateString = (v: Stored, locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
  inSast("toLocaleDateString", v, locales, options);
/** Date#toLocaleTimeString in SAST, for a stored time. */
export const sastLocaleTimeString = (v: Stored, locales?: string | string[], options?: Intl.DateTimeFormatOptions) =>
  inSast("toLocaleTimeString", v, locales, options);

/** For tests: forget whether the runtime formats time zones. */
export const resetSastZoneCheck = () => { zoneSupported = null; formats.clear(); };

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
