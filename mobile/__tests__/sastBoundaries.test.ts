/** #672 review: calendar filters, request bounds, CSV dates and shown dates are SAST on a device elsewhere, across the
 *  year boundary: 22:30 UTC on 31 Dec 2026 is 00:30 on 1 Jan 2027 in SAST. CI runs this file again with
 *  TZ=America/New_York (ci.yml, "SAST on a device in another zone"); every assertion holds in any zone. */

import { describe, expect, it } from "@jest/globals";

import { rangeBounds, when } from "@/src/features/governance/data";
import { inSpan, monthOf, range, toCsv } from "@/src/redesign/history/model";
import { dayMonth, dayMonthTime } from "@/src/redesign/format";
import { month } from "@/src/redesign/home/model";
import { parseTime, sastDay, sastLocaleDateString, sastLocaleTimeString, sastMonthStart } from "@/src/utils/sast";

const EVE = "2026-12-31T22:30:00Z"; // 1 Jan 2027, 00:30 SAST; 31 Dec, 17:30 in New York
const JAN = 2027 * 12; // January 2027, as monthOf numbers it

describe("SAST on a device in another zone", () => {
  // Only where the device really isn't on SAST (CI's New York run; UTC on the plain run).
  const elsewhere = new Date(EVE).getTimezoneOffset() !== -120;
  (elsewhere ? it : it.skip)("the device really is elsewhere", () => {
    expect(new Date(EVE).getDate()).toBe(31); // the device's own reading: still the 31st
  });

  it("reads stored times as UTC and keeps plain dates", () => {
    expect(parseTime("2026-12-31T22:30:00")?.toISOString()).toBe("2026-12-31T22:30:00.000Z"); // no zone: UTC
    expect(parseTime("2026-12-31T22:30:00-05:00")?.toISOString()).toBe("2027-01-01T03:30:00.000Z");
    expect(parseTime("not a time")).toBeNull();
    expect(parseTime(undefined)).toBeNull();
    expect(sastDay(EVE)).toBe("2027-01-01");
    expect(sastDay("2026-12-31")).toBe("2026-12-31"); // a calendar date is never moved
  });

  it("history: months, timeframes, the request bound and the CSV date are SAST", () => {
    const now = new Date("2027-01-01T10:00:00Z");
    expect(monthOf(new Date(EVE))).toBe(JAN);
    expect(range("this", now).span).toEqual([JAN, JAN]);
    expect(range("last", now).span).toEqual([JAN - 1, JAN - 1]);
    expect(range("year", now).span).toEqual([JAN, JAN + 11]);
    expect(inSpan(EVE, [JAN, JAN])).toBe(true);
    expect(inSpan("2026-12-31T21:59:00Z", [JAN, JAN])).toBe(false); // 23:59 SAST on the 31st
    expect(sastMonthStart(JAN).toISOString()).toBe("2026-12-31T22:00:00.000Z"); // the API's since: 00:00 SAST
    expect(toCsv([{ raw: { reference: "TA-1", created_at: EVE }, status: "Ready to sell" }])).toContain(",2027-01-01,");
  });

  it("home: this month's counts are SAST months", () => {
    const m = month([{ id: "a", created_at: EVE }, { id: "b", created_at: "2026-12-31T21:00:00Z" }], [], new Date("2027-01-01T10:00:00Z"));
    expect(m.submitted).toBe(1);
  });

  it("governance: a custom range runs 00:00 SAST to 00:00 SAST", () => {
    expect(rangeBounds({ key: "custom", from: "2027-01-01", to: "2027-01-01" })).toEqual({
      since: "2026-12-31T22:00:00.000Z", until: "2027-01-01T22:00:00.000Z" });
    expect(rangeBounds({ key: "today", from: "", to: "" }, new Date("2026-12-31T23:00:00Z")).since).toBe("2026-12-31T22:00:00.000Z");
    expect(rangeBounds({ key: "custom", from: "2027-02-31", to: "2027-13-01" })).toEqual({ since: "", until: "" }); // no such days
  });

  it("a stored time without a zone is UTC at the formatting call sites, not the device's local time (#672 re-review)", () => {
    const NAIVE = "2026-12-31T22:30:00"; // as some older rows hold it: UTC, 00:30 on 1 Jan in SAST
    expect(sastLocaleTimeString(NAIVE, "en-GB", { hour: "2-digit", minute: "2-digit" })).toBe("00:30");
    expect(sastLocaleDateString(NAIVE, "en-GB")).toBe("01/01/2027");
    // Governance's own formatter, whatever the locale: the naive time reads as the same instant written in UTC, and as
    // 00:30 SAST written with its offset; and it is not the device-local reading (22:30 here = 03:30Z = 05:30 SAST).
    expect(when(NAIVE)).toBe(when("2026-12-31T22:30:00Z"));
    expect(when(NAIVE)).toBe(when("2027-01-01T00:30:00+02:00"));
    expect(when(NAIVE)).not.toBe(when("2027-01-01T03:30:00Z"));
    expect(when("not a time")).toBe(""); // never the raw value
    expect(sastLocaleDateString("2026-12-31", "en-GB")).toBe("31/12/2026"); // a calendar date keeps its day
  });

  it("shown dates are the SAST day and clock", () => {
    expect(dayMonth(EVE)).toBe("1 Jan");
    expect(dayMonthTime(EVE)).toBe("1 Jan · 00:30");
  });
});
