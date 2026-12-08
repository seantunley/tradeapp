/** Every time a person reads is SAST (owner, 8 December 2026, #671), whatever the phone's or browser's own time zone.
 *  Times are stored and sent in UTC; only what is shown is SAST. South Africa has no daylight saving: UTC+2 always.
 *
 *  - Imported first by app/_layout.tsx: every Date#toLocaleString / toLocaleDateString / toLocaleTimeString without
 *    a timeZone of its own formats in SAST. A runtime that can't format a time zone is left as it is (never a crash).
 *  - sastParts / sastDate: for display code that builds its own text from a date's parts. */

export const SAST_ZONE = "Africa/Johannesburg";
const OFFSET_MS = 2 * 3_600_000;

/** A time's SAST calendar and clock (month 0-11, weekday 0 = Sunday), as Date's own getters would give in SAST. */
export function sastParts(d: Date) {
  const s = new Date(d.getTime() + OFFSET_MS); // its UTC fields are the SAST wall clock
  return {
    year: s.getUTCFullYear(), month: s.getUTCMonth(), day: s.getUTCDate(), weekday: s.getUTCDay(),
    hours: s.getUTCHours(), minutes: s.getUTCMinutes(), seconds: s.getUTCSeconds(),
  };
}

/** "2026-12-09": the SAST date (for a file name or a plain date shown). */
export function sastDate(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** 00:00 SAST of the day this time falls on, as a Date. */
export function sastStartOfDay(d: Date): Date {
  const { year, month, day } = sastParts(d);
  return new Date(Date.UTC(year, month, day) - OFFSET_MS);
}

type LocaleFn = (this: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) => string;

export function installSastDefault(): boolean {
  try {
    new Date(0).toLocaleString("en-ZA", { timeZone: SAST_ZONE }); // can this runtime format a zone at all?
  } catch {
    return false; // ponytail: the device's own zone then (SAST on a South African phone); never a crash
  }
  for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const) {
    const original = Date.prototype[name] as LocaleFn & { sast?: true };
    if (original.sast) continue;
    const inSast: LocaleFn & { sast?: true } = function (this: Date, locales, options) {
      return original.call(this, locales, { timeZone: SAST_ZONE, ...(options ?? {}) });
    };
    inSast.sast = true;
    (Date.prototype as unknown as Record<string, LocaleFn>)[name] = inSast;
  }
  return true;
}

installSastDefault();
