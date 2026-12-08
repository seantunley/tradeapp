/** #671: every date the app shows is SAST, whatever the device's own zone. 22:30 UTC on the 8th is 00:30 on the 9th. */
import { describe, expect, it } from "@jest/globals";
import { installSastDefault, sastDate, sastParts, sastStartOfDay } from "@/src/utils/sast";
import { dayMonth, dayMonthTime, dayMonthYear } from "@/src/redesign/format";
import { formatDateTime } from "@/src/features/operations/model";
import { lastOpened } from "@/src/redesign/give/shared";

const LATE = "2026-12-08T22:30:00Z";

describe("SAST", () => {
  it("reads a stored UTC time in SAST", () => {
    expect(sastParts(new Date(LATE))).toMatchObject({ year: 2026, month: 11, day: 9, weekday: 3, hours: 0, minutes: 30 });
    expect(sastDate(new Date(LATE))).toBe("2026-12-09");
    expect(sastStartOfDay(new Date(LATE)).toISOString()).toBe("2026-12-08T22:00:00.000Z"); // 00:00 SAST on the 9th
  });

  it("formats every Date#toLocale* in SAST unless a zone is given", () => {
    expect(installSastDefault()).toBe("zone");
    const d = new Date(LATE);
    expect(d.toLocaleDateString("en-GB")).toBe("09/12/2026");
    expect(d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })).toBe("00:30");
    expect(d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })).toContain("00:30");
    expect(d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })).toBe("22:30"); // own zone kept
  });

  it("shows SAST in the screens' own formats", () => {
    expect(dayMonth(LATE)).toBe("9 Dec");
    expect(dayMonthYear(LATE)).toBe("9 Dec 2026");
    expect(dayMonthTime(LATE)).toBe("9 Dec · 00:30");
    expect(formatDateTime(Date.parse(LATE))).toBe("9 Dec, 00:30");
    expect(lastOpened(LATE)).toBe("Wed 9 Dec, 00:30");
  });
});
