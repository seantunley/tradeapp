/** Every time a person reads is SAST (owner, 8 December 2026, #671), whatever the phone's or browser's own time zone.
 *  Times are stored and sent in UTC; only what is shown, and the calendar days and months people filter by, are SAST.
 *  South Africa has no daylight saving: UTC+2 always, so the arithmetic here is exact.
 *
 *  - parseTime: a stored time as a Date. ISO text with no zone is UTC, as the server means it (JS alone would read it
 *    as the device's local time).
 *  - sastParts / sastDate / sastDay / sastMonth / sastMonthStart / sastStartOfDay / sastDayStart: display code and
 *    calendar filters use these explicitly.
 *  - Imported first by app/_layout.tsx: every Date#toLocaleString / toLocaleDateString / toLocaleTimeString without a
 *    timeZone of its own formats in SAST, as a safety net for formatting the helpers don't cover. A runtime that
 *    can't format a time zone gets the same SAST wall clock by shifting the time (deterministic, never the device's). */

export const SAST_ZONE = "Africa/Johannesburg";
const OFFSET_MS = 2 * 3_600_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** A stored time as a Date, or null when it isn't one. ISO text without a zone is UTC. */
export function parseTime(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") return Number.isFinite(v) ? new Date(v) : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const s = v.trim();
  const d = new Date(DATE_ONLY.test(s) || HAS_ZONE.test(s) ? s : `${s}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A time's SAST calendar and clock (month 0-11, weekday 0 = Sunday), as Date's own getters would give in SAST. */
export function sastParts(d: Date) {
  const s = new Date(d.getTime() + OFFSET_MS); // its UTC fields are the SAST wall clock
  return {
    year: s.getUTCFullYear(), month: s.getUTCMonth(), day: s.getUTCDate(), weekday: s.getUTCDay(),
    hours: s.getUTCHours(), minutes: s.getUTCMinutes(), seconds: s.getUTCSeconds(),
  };
}

/** "2026-12-09": the SAST date of a time. */
export function sastDate(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 10);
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

type LocaleFn = (this: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) => string;

export function installSastDefault(): "zone" | "shift" {
  let zone = true;
  try {
    new Date(0).toLocaleString("en-ZA", { timeZone: SAST_ZONE }); // can this runtime format a zone at all?
  } catch {
    zone = false;
  }
  for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const) {
    const original = Date.prototype[name] as LocaleFn & { sast?: true };
    if (original.sast) continue;
    const inSast: LocaleFn & { sast?: true } = zone
      ? function (this: Date, locales, options) { return original.call(this, locales, { timeZone: SAST_ZONE, ...(options ?? {}) }); }
      : function (this: Date, locales, options) {
        if (options?.timeZone) return original.call(this, locales, options);
        // No zone support: the device-local reading of a time shifted so that its local clock is SAST's.
        const shifted = new Date(this.getTime() + OFFSET_MS + this.getTimezoneOffset() * 60_000);
        return original.call(shifted, locales, options);
      };
    inSast.sast = true;
    (Date.prototype as unknown as Record<string, LocaleFn>)[name] = inSast;
  }
  return zone ? "zone" : "shift";
}

installSastDefault();
