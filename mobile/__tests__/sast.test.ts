/** #671: every date the app shows is SAST, whatever the device's own zone. 22:30 UTC on the 8th is 00:30 on the 9th. */
import { describe, expect, it } from "@jest/globals";
import { parseTime, resetSastZoneCheck, sastDate, sastLocaleDateString, sastLocaleString, sastLocaleTimeString, sastParts, sastStartOfDay } from "@/src/utils/sast";
import { dayMonth, dayMonthTime, dayMonthYear } from "@/src/redesign/format";
import { formatDateTime } from "@/src/features/operations/model";
import { lastOpened } from "@/src/redesign/give/shared";

const LATE = "2026-12-08T22:30:00Z";

describe("SAST", () => {
  it("reuses explicit formats without mixing locales, options or timestamps", () => {
    for (const locale of ["en-ZA", "en-GB", "en-ZA"]) {
      for (const date of [new Date(LATE), new Date(0)]) {
        for (const opts of [{ month: "short" }, { hour: "numeric", minute: "2-digit" }] as const) {
          expect(sastLocaleString(date, locale, opts)).toBe(
            date.toLocaleString(locale, { ...opts, timeZone: "Africa/Johannesburg" }));
        }
      }
    }
  });

  it("reads a stored UTC time in SAST", () => {
    expect(sastParts(new Date(LATE))).toMatchObject({ year: 2026, month: 11, day: 9, weekday: 3, hours: 0, minutes: 30 });
    expect(sastDate(new Date(LATE))).toBe("2026-12-09");
    expect(sastStartOfDay(new Date(LATE)).toISOString()).toBe("2026-12-08T22:00:00.000Z"); // 00:00 SAST on the 9th
  });

  it("formats in SAST explicitly, always, and Date itself is left alone (#672 review)", () => {
    const d = new Date(LATE);
    expect(sastLocaleDateString(d, "en-GB")).toBe("09/12/2026");
    expect(sastLocaleTimeString(d, "en-GB", { hour: "2-digit", minute: "2-digit" })).toBe("00:30");
    expect(sastLocaleString(d, "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })).toContain("00:30");
    expect(sastLocaleTimeString(d, "en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })).toBe("00:30"); // the rule wins
    expect(d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })).toBe("22:30"); // not patched
    expect(sastLocaleDateString(new Date(NaN), "en-GB")).toBe(""); // not a time: nothing shown (#672 re-review)
    expect(sastLocaleDateString("not a time", "en-GB")).toBe("");
  });

  it("a runtime that can't format the zone still shows SAST, deterministically (the wall clock as UTC)", () => {
    const real = Date.prototype.toLocaleString, realTime = Date.prototype.toLocaleTimeString;
    const noZone = (orig: any) => function (this: Date, l?: any, o?: any) {
      if (o?.timeZone && o.timeZone !== "UTC") throw new RangeError("no zone support");
      return orig.call(this, l, o);
    };
    Date.prototype.toLocaleString = noZone(real) as any;
    Date.prototype.toLocaleTimeString = noZone(realTime) as any;
    resetSastZoneCheck();
    try {
      expect(sastLocaleTimeString(new Date(LATE), "en-GB", { hour: "2-digit", minute: "2-digit" })).toBe("00:30");
      const named = sastLocaleTimeString(LATE, "en-GB", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
      expect(named).toBe("00:30 SAST"); // the shifted wall clock is never labelled UTC
    } finally {
      Date.prototype.toLocaleString = real;
      Date.prototype.toLocaleTimeString = realTime;
      resetSastZoneCheck();
    }
  });

  it("never throws or invents a time for a value that isn't one", () => {
    expect(parseTime(1e20)).toBeNull(); // finite, but past Date's range
    expect(parseTime(Number.NaN)).toBeNull();
    expect(parseTime(new Date(NaN))).toBeNull();
    expect(sastDate(new Date(NaN))).toBe("");
    expect(sastDate(new Date(8.64e15))).toBe(""); // the last valid instant, shifted past the range
  });

  it("shows SAST in the screens' own formats", () => {
    expect(dayMonth(LATE)).toBe("9 Dec");
    expect(dayMonthYear(LATE)).toBe("9 Dec 2026");
    expect(dayMonthTime(LATE)).toBe("9 Dec · 00:30");
    expect(formatDateTime(Date.parse(LATE))).toBe("9 Dec, 00:30");
    expect(lastOpened(LATE)).toBe("Wed 9 Dec, 00:30");
  });
});
