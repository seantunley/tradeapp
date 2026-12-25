import { describe, expect, it } from "@jest/globals";
import { coverGauge } from "@/src/redesign/give/view";
import { coverChange as coverChangeAt, coverPosition, coverTime, coverTimeLines, detailTime, feedCountdown, submissionTimeline } from "@/src/redesign/vehicle/desktopModel";
describe("vehicle detail mockup data", () => {
  it("splits a cover's time into the day and the hour for the covers table (#1530)", () => {
    const now = Date.parse("2026-12-11T20:00:00Z");
    expect(coverTimeLines({ updated_at: "2026-12-11T07:27:00Z" }, now)).toEqual(["Today", "09:27"]);
    expect(coverTimeLines({ updated_at: "2026-12-10T09:05:00Z" }, now)).toEqual(["10 Dec", "11:05"]);
    expect(coverTimeLines({}, now)).toEqual(["—"]);
  });
  it("uses open covers only and the current positive trade value for the gauge", () => {
    const covers = [{ id: "a", price_zar: 435000 }, { id: "b", price_zar: 425000 }, { id: "c", price_zar: 410000 }, { id: "d", price_zar: 900000, status: "expired" }];
    expect(coverPosition(covers, 420000)?.percent.toFixed(1)).toBe("3.6");
    expect(coverPosition([{ id: "a", price_zar: 265000 }, { id: "b", price_zar: 260000 }], 284318)?.percent.toFixed(1)).toBe("-6.8");
    expect(coverPosition(covers, null)).toBeNull();
    expect(coverPosition(covers, 0)).toBeNull();
    expect(coverPosition([], 420000)).toBeNull();
    expect(coverPosition([{ id: "bad", price_zar: NaN }], 420000)).toBeNull();
  });
  it("colours the percentage by the dial's own zones, the 5% edges inside the green (#889 review)", () => {
    const side = (price_zar: number, trade: number) => {
      const at = coverPosition([{ id: "a", price_zar }], trade)!, g = coverGauge(trade, null, price_zar)!;
      expect(at.side).toBe(price_zar < g.lo ? "below" : price_zar > g.hi ? "above" : "inside");
      return at.side;
    };
    expect(side(298750, 284318)).toBe("above"); // 5.1%: the rounded band ended at R299 000
    expect(side(210000, 200000)).toBe("inside"); // exactly 5%
    expect(side(210001, 200000)).toBe("above");
    expect(side(190000, 200000)).toBe("inside"); // exactly -5%
    expect(side(189999, 200000)).toBe("below");
  });
  it("shows only proven revisions and distinguishes a new cover from a renewal", () => {
    const created_at = "2026-12-11T06:00:00Z", at = "2026-12-11T07:00:00Z";
    const row = { id: "a", price_zar: 265000, created_at, updated_at: "2026-12-11T08:00:00Z" };
    const now = Date.parse("2026-12-11T20:00:00Z"), coverChange = (c: any) => coverChangeAt(c, now);
    expect(coverChange({ ...row, updated_at: created_at })).toBe("New");
    expect(coverChangeAt({ ...row, updated_at: created_at }, now + 3 * 3600000)).toBe("Unchanged"); // 01:00 SAST the next day
    expect(coverChange({ ...row, price_history_incomplete: false })).toBe("Unchanged");
    expect(coverChange({ ...row, price_history_incomplete: true })).toBeNull();
    expect(coverChange({ ...row, updated_at: at, price_revision: { at, from_zar: 260000, to_zar: 265000 } })).toBe(5000);
    expect(coverChange({ ...row, updated_at: at, price_revision: { at, from_zar: 267000, to_zar: 265000 } })).toBe(-2000);
    // Raised at 09:00 SAST, then renewed at the same price at 10:00: the latest update changed nothing (#889 review).
    const raised = { at: "2026-12-11T09:00:00+02:00", from_zar: 260000, to_zar: 265000 };
    expect(coverChange({ ...row, price_revision: raised })).toBe("Unchanged");
    expect(coverChange({ ...row, updated_at: at, price_revision: raised })).toBe(5000); // one instant, two offsets
    expect(coverChange({ ...row, price_history_incomplete: true, price_revision: raised })).toBeNull();
    expect(coverChange({ ...row, price_revision: { ...raised, at: "invalid" } })).toBeNull();
  });
  it("formats stored UTC timestamps in SAST, including timestamps without a zone", () => {
    expect(detailTime("2026-12-02T07:14:00")).toBe("02 Dec 2026, 09:14");
    const cover = { id: "a", price_zar: 1, updated_at: "2026-12-02T07:27:00Z" };
    expect(coverTime(cover, Date.parse("2026-12-02T21:00:00Z"))).toBe("09:27");
    expect(coverTime(cover, Date.parse("2026-12-02T23:00:00Z"))).toBe("2 Dec, 09:27"); // 01:00 SAST the next day
    expect(detailTime("invalid")).toBe("—");
  });
  it("never shows a negative timer or invents an expiry", () => {
    const now = Date.parse("2026-12-02T07:14:00Z");
    expect(feedCountdown("2026-12-02T13:38:00", now)).toBe("6h 24m left open for covers");
    expect(feedCountdown("2026-12-15T23:14:00Z", now, "open-for-cover")).toBe("Open for cover for 13d 16h");
    expect(feedCountdown("2026-12-02T07:14:00Z", now)).toBe("Covers closed");
    expect(feedCountdown(undefined, now)).toBe("Closing time unavailable");
  });
  it("keeps pending steps incomplete and records an actual outcome", () => {
    const pending = submissionTimeline({ status: "pending", priced_at: "2026-12-01T07:14:00Z" }, Date.now());
    expect(pending[1].complete).toBe(false);
    expect(pending[2].current).toBe(false);
    expect(pending[3].complete).toBe(false);
    const closed = submissionTimeline({ status: "priced", deal: { done: false, updated_at: "2026-12-02T07:30:00Z" } }, Date.now());
    expect(closed[3]).toMatchObject({ complete: true, detail: "02 Dec 2026, 09:30" });
  });
});
