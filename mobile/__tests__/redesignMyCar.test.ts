/** Car Feed My car (#479): the cover range and status, the gauge's figures, the contact links and the sticky bar. */
import { describe, expect, it } from "@jest/globals";

import { coverRange, coverStatus, gaugeFigures, showBar, telHref, waHref } from "@/src/redesign/vehicle/view";

const NOW = Date.parse("2026-12-07T10:00:00Z");

describe("covers", () => {
  it("ranges over the open covers only", () => {
    const covers = [
      { id: "a", price_zar: 338000 },
      { id: "b", price_zar: 322000, status: "active" },
      { id: "c", price_zar: 400000, status: "declined" },
    ];
    expect(coverRange(covers, NOW)).toBe("R 322 000–R 338 000");
    expect(coverRange([covers[0]], NOW)).toBe("R 338 000");
    expect(coverRange([covers[2]], NOW)).toBeNull();
  });

  it("says Declined, the cover's own time left, or Open", () => {
    expect(coverStatus({ id: "a", price_zar: 1, status: "declined" }, NOW)).toEqual({ text: "Declined", warn: false });
    expect(coverStatus({ id: "a", price_zar: 1 }, NOW)).toEqual({ text: "Open", warn: false });
    expect(coverStatus({ id: "a", price_zar: 1, expires_at: "2026-12-08T12:00:00Z" }, NOW)).toEqual({ text: "1d 2h left", warn: true });
  });
});

describe("gauge", () => {
  it("draws nothing without a TransUnion trade value", () => {
    expect(gaugeFigures(null, 350000, [300000])).toBeNull();
    expect(gaugeFigures(0, 350000, [300000])).toBeNull();
  });
  it("bands 5% either side of the trade value, with room for every cover and the retail value", () => {
    const g = gaugeFigures(312000, 359000, [338000, 331500, 322000])!;
    expect([g.lo, g.hi]).toEqual([296000, 328000]);
    expect(g.min).toBeLessThanOrEqual(296000);
    expect(g.max).toBeGreaterThanOrEqual(359000);
    expect(gaugeFigures(312000, null, [200000])!.min).toBeLessThanOrEqual(200000);
  });
});

describe("contact and bar", () => {
  it("calls and WhatsApps South African numbers", () => {
    expect(telHref("082 555 0142")).toBe("tel:0825550142");
    expect(waHref("082 555 0142")).toBe("https://wa.me/27825550142");
    expect(waHref("+27 82 555 0142")).toBe("https://wa.me/27825550142");
  });
  it("shows the Deal done bar only after scrolling past the hero", () => {
    expect(showBar(0)).toBe(false);
    expect(showBar(361)).toBe(true);
  });
});
